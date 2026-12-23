"""Extract a PDF into private, page-preserving Supabase import files.

Install requirements-rag.txt locally. Nothing in the output belongs in GitHub.
"""
import argparse
import csv
import hashlib
import json
import re
import uuid
from pathlib import Path


def clean_page(text):
    lines = text.splitlines()
    lines = [line for line in lines if not re.match(r"^THE OPERATOR[’ʼ']S PRIMER\s*[·.]\s*GENERAL EDITION", line.strip())]
    while lines and not lines[-1].strip():
        lines.pop()
    if lines and re.fullmatch(r"\d{1,4}", lines[-1].strip()):
        lines.pop()  # Printed footer; citations retain the physical PDF page index.
    text = '\n'.join(lines)
    text = re.sub(r'(?<=[A-Za-z])[\u2010\u00ad]\s*\n\s*(?=[a-z])', '', text)
    text = re.sub(r'(?<=[A-Za-z])-\s*\n\s*(?=[a-z])', '-', text)
    text = text.replace('\u2014', ' - ').replace('\u00ad', '')
    text = re.sub(r'[ \t]+', ' ', text)
    text = re.sub(r'\n{3,}', '\n\n', text)
    return text.strip()


def chunks_of(text, size=1400, overlap=160):
    start = 0
    while start < len(text):
        end = min(start + size, len(text))
        if end < len(text):
            boundary = max(text.rfind('\n', start + size // 2, end), text.rfind(' ', start + size // 2, end))
            if boundary > start:
                end = boundary
        value = text[start:end].strip()
        if value:
            yield value
        if end == len(text):
            break
        start = max(start + 1, end - overlap)
        # Overlap begins at a word boundary rather than inside a word.
        while start < end and start > 0 and text[start - 1].isalnum() and text[start].isalnum():
            start += 1


def passages(pages, document_id, skip_pages=frozenset()):
    current_section, current_title = '', 'Introduction'
    rows = []
    heading = re.compile(r'^(F\d{1,2}[ab]?\.\d{1,2}|MODULE M\d{1,2}[ab]?|FM\d{1,2})\s*[-:]\s*(.+)$', re.I)
    for page in pages:
        if page['page'] in skip_pages:
            continue
        text = clean_page(page['text'])
        if not text:
            continue
        segments, collected = [], []
        for line in text.splitlines():
            match = heading.match(line.strip())
            if line.strip().startswith('VOLUME '):
                if collected:
                    segments.append((current_section, current_title, '\n'.join(collected)))
                current_section, current_title = '', line.strip()
                collected = [line]
                continue
            if match:
                if collected:
                    segments.append((current_section, current_title, '\n'.join(collected)))
                current_section, current_title = match.group(1), match.group(2).strip()
                collected = [line]
            else:
                collected.append(line)
        if collected:
            segments.append((current_section, current_title, '\n'.join(collected)))
        for section, title, segment in segments:
            for content in chunks_of(segment.strip()):
                ordinal = len(rows)
                rows.append({'id': str(uuid.uuid5(uuid.UUID(document_id), str(ordinal))),
                             'document_id': document_id, 'ordinal': ordinal,
                             'page_start': page['page'], 'page_end': page['page'],
                             'section': section[:40], 'section_title': title[:200], 'content': content})
    return rows


def write_csv(path, rows):
    with path.open('w', newline='', encoding='utf-8') as stream:
        writer = csv.DictWriter(stream, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def knowledge_units(pages, document_id, skip_pages=frozenset()):
    """Keep a principle intact across pages, with an exact page map for quotations.

    Non-principle material stays in page-sized units. No overlapping chunks are
    concatenated, so the resulting text has no duplicated overlap or missing tail.
    """
    heading = re.compile(r'^(F\d{1,2}[ab]?\.\d{1,2}|MODULE M\d{1,2}[ab]?|FM\d{1,2})\s*[-:]\s*(.+)$', re.I)
    rows, current = [], None

    def flush():
        nonlocal current
        if not current:
            return
        blocks = current.pop('blocks')
        content = '\n\n'.join(block['text'] for block in blocks)
        if len(content) > 20000:
            raise ValueError('A reference unit exceeds 20000 characters; add a meaningful section boundary.')
        references = sorted(set(re.findall(r'\bF\d{1,2}[ab]?\.\d{1,2}\b', content, re.I)) - {current['section']})
        ordinal = len(rows)
        rows.append({'id': str(uuid.uuid5(uuid.UUID(document_id), f'unit:{ordinal}')),
                     'document_id': document_id, 'ordinal': ordinal, **current,
                     'page_start': blocks[0]['page'], 'page_end': blocks[-1]['page'],
                     'content': content, 'page_blocks': json.dumps(blocks, ensure_ascii=False),
                     'cross_references': json.dumps(references)})
        current = None

    for page in pages:
        if page['page'] in skip_pages:
            flush()
            continue
        text = clean_page(page['text'])
        if not text:
            continue
        # A generic resource without principle headings remains page based.
        if current and not re.fullmatch(r'F\d{1,2}[ab]?\.\d{1,2}', current['section'], re.I):
            flush()
        for line in text.splitlines():
            match = heading.match(line.strip())
            if match or line.strip().startswith('VOLUME '):
                flush()
                current = {'section': match.group(1) if match else '',
                           'section_title': match.group(2).strip() if match else line.strip(), 'blocks': []}
            if current is None:
                current = {'section': '', 'section_title': 'Reference', 'blocks': []}
            if not current['blocks'] or current['blocks'][-1]['page'] != page['page']:
                current['blocks'].append({'page': page['page'], 'text': ''})
            block = current['blocks'][-1]
            block['text'] += ('\n' if block['text'] else '') + line
        # Complete heading continuations without pulling body text into the title.
        if re.fullmatch(r'F\d{1,2}[ab]?\.\d{1,2}', current['section'], re.I):
            first = current['blocks'][0]['text']
            if 'PRINCIPLE:' in first:
                header = first.split('PRINCIPLE:', 1)[0]
                current['section_title'] = re.sub(r'^F\d{1,2}[ab]?\.\d{1,2}\s*[-:]\s*', '', header, flags=re.I).replace('\n', ' ').strip()[:300]
    flush()
    return rows


def sql_literal(value):
    if isinstance(value, bool):
        return 'true' if value else 'false'
    if isinstance(value, int):
        return str(value)
    return "'" + str(value).replace("'", "''") + "'"


def create_import(pages, pdf_bytes, title, slug, version, output, priority=50, skip_pages=frozenset()):
    checksum = hashlib.sha256(pdf_bytes).hexdigest()
    document_id = str(uuid.uuid5(uuid.NAMESPACE_URL, f'machiavelli:{slug}:{version}:{checksum}'))
    document = {'id': document_id, 'slug': slug, 'title': title, 'version': version,
                'sha256': checksum, 'page_count': len(pages), 'priority': priority, 'active': True}
    rows = passages(pages, document_id, skip_pages)
    units = knowledge_units(pages, document_id, skip_pages)
    if not rows or not units:
        raise ValueError('No readable passages. A scanned PDF needs OCR before import.')
    output.mkdir(parents=True, exist_ok=True)
    write_csv(output / 'documents.csv', [document])
    write_csv(output / 'chunks.csv', rows)
    write_csv(output / 'units.csv', units)
    # SQL is repeatable and retires prior versions atomically. Keep it private.
    statements = ['begin;', 'set local standard_conforming_strings = on;',
                  f'select pg_advisory_xact_lock(hashtextextended({sql_literal(slug)}, 0));',
                  f'update public.knowledge_documents set active = false where slug = {sql_literal(slug)};']
    columns = ', '.join(document)
    values = ', '.join(sql_literal(value) for value in document.values())
    assignments = ', '.join(f'{key} = excluded.{key}' for key in document if key != 'id')
    statements.append(f'insert into public.knowledge_documents ({columns}) values ({values}) on conflict (id) do update set {assignments};')
    # Replace exactly this version's index; ordinal IDs may change meaning after re-extraction.
    statements.extend([f'delete from public.knowledge_chunks where document_id = {sql_literal(document_id)};',
                       f'delete from public.knowledge_units where document_id = {sql_literal(document_id)};'])
    columns = ', '.join(rows[0])
    values = ',\n'.join('(' + ', '.join(sql_literal(value) for value in row.values()) + ')' for row in rows)
    statements.append(f'insert into public.knowledge_chunks ({columns}) values\n{values}\n;')
    columns = ', '.join(units[0])
    values = ',\n'.join('(' + ', '.join(sql_literal(value) for value in row.values()) + ')' for row in units)
    statements.append(f'insert into public.knowledge_units ({columns}) values\n{values}\n;')
    statements.append('commit;')
    (output / 'import.private.sql').write_text('\n'.join(statements), encoding='utf-8')
    manifest = {**document, 'chunk_count': len(rows), 'unit_count': len(units), 'indexed_pages': sorted({row['page_start'] for row in rows}),
                'skipped_pages': sorted(skip_pages), 'citation_pages': '1-based physical PDF pages',
                'typography': 'Em dashes normalized to hyphens; soft line-break hyphenation joined.'}
    (output / 'manifest.json').write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pdf', type=Path, required=True)
    parser.add_argument('--title', required=True)
    parser.add_argument('--slug', required=True)
    parser.add_argument('--version', required=True, help='Use a new version label when the PDF changes.')
    parser.add_argument('--priority', type=int, default=50, choices=range(101), metavar='0-100')
    parser.add_argument('--skip-pages', default='', help='Comma-separated physical page numbers, e.g. 1,2,3,4 for cover and contents.')
    parser.add_argument('--output', type=Path, default=Path('.rag/import'))
    args = parser.parse_args()
    if not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,79}', args.slug):
        parser.error('Slug must contain lowercase letters, numbers, and hyphens.')
    import fitz
    with fitz.open(args.pdf) as pdf:
        pages = [{'page': index + 1, 'text': page.get_text(sort=True)} for index, page in enumerate(pdf)]
    skipped = {int(value) for value in args.skip_pages.split(',') if value.strip()}
    if not skipped.issubset(range(1, len(pages) + 1)):
        parser.error('A skipped page is outside the PDF.')
    manifest = create_import(pages, args.pdf.read_bytes(), args.title, args.slug, args.version,
                             args.output, args.priority, skipped)
    print(json.dumps({key: manifest[key] for key in ['id', 'title', 'version', 'page_count', 'chunk_count', 'sha256']}, indent=2))


if __name__ == '__main__':
    main()
