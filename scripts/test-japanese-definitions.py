import importlib.util
from pathlib import Path
import unittest
import sys
sys.dont_write_bytecode = True

spec = importlib.util.spec_from_file_location('builder', Path(__file__).with_name('build-japanese-definitions.py'))
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)

class DefinitionExtraction(unittest.TestCase):
    def test_uses_japanese_entries_not_chinese_or_english(self):
        self.assertEqual(builder.extract_entry({'lang_code': 'en', 'word': 'test', 'senses': [{'glosses': ['試験']}]}), {})

    def test_indexes_written_form_without_leaking_other_spellings_senses(self):
        result = builder.extract_entry({'lang_code': 'ja', 'word': 'かえる', 'pos_title': '動詞',
            'forms': [{'form': '帰る', 'tags': ['kanji']}, {'form': '孵る', 'tags': ['kanji']}],
            'senses': [{'glosses': ['もとにもどる。']}, {'glosses': ['(帰る) 元の場所に戻る。']}, {'glosses': ['(孵る) 卵から生まれる。']}]})
        self.assertEqual(result['帰る']['glosses'], ['もとにもどる。', '(帰る) 元の場所に戻る。'])
        self.assertEqual(result['帰る']['word'], 'かえる')
        self.assertEqual(len(result['かえる']['glosses']), 3)

    def test_does_not_label_a_spelling_pointer_as_a_definition(self):
        self.assertEqual(builder.extract_entry({'lang_code': 'ja', 'word': '帰る', 'senses': [
            {'glosses': ['かえるの漢字表記。'], 'form_of': [{'word': 'かえる'}]}]}), {})

    def test_preserves_spelling_restrictions_across_nested_senses(self):
        # Actual sense chains from the pinned Japanese Wiktionary extraction.
        result = builder.extract_entry({'lang_code': 'ja', 'word': 'かえる',
            'forms': [{'form': f, 'tags': ['kanji']} for f in ['変える', '換える', '替える']],
            'senses': [{'glosses': ['(変える) ものごとを別の状態や性質にする。変化させる。[9-10世紀～]']},
                {'glosses': ['(換える, 替える, 複合動詞の後項動詞)', '交換して～する。']}]})
        self.assertNotIn('交換して～する。', result['変える']['glosses'])
        self.assertIn('交換して～する。', result['換える']['glosses'])

    def test_recognizes_square_spelling_labels_in_nested_senses(self):
        result = builder.extract_entry({'lang_code': 'ja', 'word': 'みる',
            'forms': [{'form': f, 'tags': ['kanji']} for f in ['見る', '視る', '看る', '診る']],
            'senses': [{'glosses': ['【見る・視る】目を使って、物の形や色を知る。']},
                {'glosses': ['世話をする。対処する。指導・監督する。']},
                {'glosses': ['世話をする。対処する。指導・監督する。', '【看る】病人の世話をする。介護する。看取る、看護する。']},
                {'glosses': ['【診る】患者の具合を調べる。診察する、診断する。']}]})
        self.assertEqual(len(result['見る']['glosses']), 2)
        self.assertTrue(any('患者' in g for g in result['診る']['glosses']))
        self.assertFalse(any('目を使って' in g for g in result['診る']['glosses']))

if __name__ == '__main__': unittest.main()
