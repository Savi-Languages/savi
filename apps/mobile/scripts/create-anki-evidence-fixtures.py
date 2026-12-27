from pathlib import Path
from tempfile import TemporaryDirectory
from anki.collection import Collection
import zipfile,json,sqlite3
root=Path(__file__).resolve().parents[1]/"qa"/"fixtures"
for legacy in (False,True):
 name='legacy' if legacy else 'modern'
 with TemporaryDirectory(dir=root) as tmp:
  col=Collection(str(Path(tmp)/'collection.anki2'))
  model=col.models.by_name('Basic')
  note=col.new_note(model)
  note['Front']='<b>雨</b>が止んだ。'
  note['Back']='Original Savi QA evidence fixture. Never a personal review.'
  col.add_note(note,1)
  card=note.cards()[0];card.queue=2;card.type=2;card.ivl=21;card.reps=3
  col.update_card(card)
  col.export_collection_package(str(root/('anki-'+name+'.colpkg')),include_media=False,legacy=legacy)
  with zipfile.ZipFile(root/('anki-'+name+'.colpkg')) as z:
   print(name,[(i.filename,i.file_size) for i in z.infolist()])
