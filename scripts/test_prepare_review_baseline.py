import unittest
from prepare_review_baseline import convert

class BaselineImportTests(unittest.TestCase):
    def test_does_not_promote_sentence_exposure_or_unreviewed_words(self):
        baseline={'records':[
            {'id':'a','term':'食べる','aliases':['たべる'],'kind':'word','status':'confirmed_known','confirmation':{'meaningScope':'eat'}},
            {'id':'b','term':'食べる。','kind':'sentence','status':'confirmed_known'},
            {'id':'c','term':'食べ物','kind':'word','status':'unreviewed'},
        ]}
        rows=convert(baseline)['records']
        self.assertEqual([r['id'] for r in rows],['seed:a'])
        self.assertEqual(rows[0]['forms'],['食べる','たべる'])
        self.assertEqual(rows[0]['source'],'confirmed')

    def test_japanese_meaning_respects_api_utf8_byte_limit(self):
        data={'records':[{'id':'a','term':'食べる','kind':'word','status':'confirmed_known','confirmation':{'meaningScope':'語'*4000}}]}
        row=convert(data)['records'][0]
        self.assertLessEqual(len(row['meaning'].encode('utf-8')),4000)
        self.assertNotIn('\ufffd',row['meaning'])

    def test_family_confirmation_keeps_shared_scope(self):
        rows=convert({'records':[]},{'familyConfirmations':[{'members':['つなぐ','つながる'],'meaningScope':'connect or be connected'}]})['records']
        self.assertEqual(rows[0]['forms'],['つなぐ','つながる'])
        self.assertEqual(rows[0]['meaning'],'connect or be connected')

if __name__=='__main__':
    unittest.main()
