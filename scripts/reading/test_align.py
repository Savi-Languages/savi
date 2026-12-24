import unittest
from align import matched_sentences
class AlignmentTest(unittest.TestCase):
    def test_missing_text_keeps_no_timing(self):
        result=matched_sentences(['猫。','犬。'],[{'text':'猫。','start':1,'end':2,'words':[{'word':'猫','start':1,'end':1.5}]}])
        self.assertEqual(result[0]['words'][0]['endMs'],1500)
        self.assertEqual(result[1],{'text':'犬。'})
    def test_zero_duration_does_not_become_alignment(self):
        self.assertEqual(matched_sentences(['猫'],[{'text':'猫','start':1,'end':1}]),[{'text':'猫'}])
if __name__ == '__main__':unittest.main()
