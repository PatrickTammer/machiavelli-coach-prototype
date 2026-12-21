import csv
import json
import tempfile
import unittest
import uuid
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ingest_knowledge import clean_page, chunks_of, passages, create_import, sql_literal


class IngestionTests(unittest.TestCase):
    def test_page_cleanup_preserves_content_and_removes_printed_footer(self):
        value = clean_page("THE OPERATOR’S PRIMER · GENERAL EDITION\n\nA rela‐\ntionship matters.\n\n37\n")
        self.assertEqual(value, 'A relationship matters.')

    def test_chunks_are_bounded_and_preserve_words(self):
        text = ' '.join('word' + str(index) for index in range(1000))
        chunks = list(chunks_of(text))
        self.assertTrue(all(len(chunk) <= 1400 for chunk in chunks))
        self.assertEqual(set(text.split()), set(' '.join(chunks).split()))

    def test_section_boundary_and_physical_page_numbers(self):
        pages = [{'page': 10, 'text': 'F1.2 - Informal power\nFirst principle.\nF1.3 - Network position\nSecond principle.'},
                 {'page': 11, 'text': 'Continuation of the second principle.'},
                 {'page': 12, 'text': 'VOLUME III - REFERENCES\nA reference appendix.'}]
        rows = passages(pages, str(uuid.uuid4()))
        self.assertEqual([row['section'] for row in rows], ['F1.2', 'F1.3', 'F1.3', ''])
        self.assertEqual([row['page_start'] for row in rows], [10, 10, 11, 12])

    def test_import_is_repeatable_and_versioned_with_private_outputs(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            pages = [{'page': 1, 'text': 'Cover'}, {'page': 2, 'text': "F6b.2 - Negotiation\nA source's content."}]
            first = create_import(pages, b'pdf', 'Resource', 'resource', 'v1', output, skip_pages={1})
            second = create_import(pages, b'pdf', 'Resource', 'resource', 'v1', output, skip_pages={1})
            self.assertEqual(first['id'], second['id'])
            with (output / 'chunks.csv').open() as stream:
                row = next(csv.DictReader(stream))
            self.assertEqual(row['page_start'], '2')
            self.assertEqual(row['section'], 'F6b.2')
            self.assertIn('on conflict (id)', (output / 'import.private.sql').read_text())
            self.assertIn("source''s", (output / 'import.private.sql').read_text())
            self.assertEqual(json.loads((output / 'manifest.json').read_text())['skipped_pages'], [1])
            changed = create_import(pages, b'changed-pdf', 'Resource', 'resource', 'v2', output)
            self.assertNotEqual(first['id'], changed['id'])

    def test_sql_values_are_quoted(self):
        self.assertEqual(sql_literal("'); drop table t; --"), "'''); drop table t; --'")


if __name__ == '__main__':
    unittest.main()
