import importlib.util,pathlib,unittest
spec=importlib.util.spec_from_file_location('exporter',pathlib.Path(__file__).with_name('export-watch-review-evidence.py'));m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class EvidenceExtraction(unittest.TestCase):
 def test_multiple_highlights_deduplicate_without_losing_target(self):
  self.assertEqual(m.extract(['Front'],['<b>白紙</b>に戻す。<b>白紙</b>']),[('白紙','highlighted target')])
 def test_whole_sentence_does_not_claim_each_word_is_known(self):
  self.assertEqual(m.extract(['Front'],['手をつなぐ']),[('手をつなぐ','whole card prompt')])
 def test_ruby_and_audio_are_not_targets(self):
  self.assertEqual(m.extract(['Expression'],['<b>放題[ほうだい]</b>[sound:a.mp3]']),[('放題','highlighted target')])
if __name__=='__main__':unittest.main()
