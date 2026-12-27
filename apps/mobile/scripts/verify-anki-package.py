"""Interop acceptance in a temporary Anki collection, never the user's profile.
Requires the official anki wheel. Pass the generated .apkg path as the argument.
"""
from pathlib import Path
from tempfile import TemporaryDirectory
import sys, zipfile, json
from anki.collection import Collection, ImportAnkiPackageRequest
package=Path(sys.argv[1]).resolve()
with TemporaryDirectory(prefix='savi-anki-import-') as folder:
 col=Collection(str(Path(folder)/'collection.anki2'))
 try:
  col.import_anki_package(ImportAnkiPackageRequest(package_path=str(package)))
  first=col.db.scalar('SELECT count(*) FROM notes')
  assert first==1, first
  col.import_anki_package(ImportAnkiPackageRequest(package_path=str(package)))
  assert col.db.scalar('SELECT count(*) FROM notes')==1, 'duplicate on reimport'
  assert col.db.scalar('SELECT count(*) FROM cards')==1
  assert col.db.scalar('SELECT sum(reps) FROM cards')==0
  with zipfile.ZipFile(package) as archive:
   media=json.loads(archive.read('media'))
   for key,name in media.items():
    assert (Path(col.media.dir())/name).read_bytes()==archive.read(key)
  print('PASS: Anki imported one note and one new card; reimport created no duplicate; media bytes retained.')
  print('Fields:',col.db.scalar('SELECT flds FROM notes').replace('\x1f',' | '))
 finally: col.close()
