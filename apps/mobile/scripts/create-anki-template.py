"""Rebuild the empty legacy .apkg database (genanki==0.13.1, MIT).
No personal Anki collection is opened. Runtime export uses bundled sql.js.
"""
from pathlib import Path
import genanki, sqlite3, tempfile, zipfile, json
root = Path(__file__).resolve().parents[1]
model = genanki.Model(1984700620, 'Savi Mobile Export v1',
 fields=[{'name':'Front'}, {'name':'Back'}, {'name':'Audio'}],
 templates=[{'name':'Recall', 'qfmt':'{{Front}}', 'afmt':'{{FrontSide}}<hr id="answer">{{Back}}<br>{{Audio}}'}],
 css='.card { font: 22px sans-serif; text-align: left; line-height: 1.7; } .reading { color: #777; font-size: 18px; }')
deck = genanki.Deck(1984700621, 'Savi')
deck.add_note(genanki.Note(model=model, fields=['placeholder','placeholder','']))
with tempfile.TemporaryDirectory() as folder:
 package = Path(folder)/'template.apkg'
 genanki.Package(deck).write_to_file(str(package))
 target = root/'src/assets/anki-template.anki2'
 with zipfile.ZipFile(package) as z: target.write_bytes(z.read('collection.anki2'))
 with sqlite3.connect(target) as db:
  db.execute('DELETE FROM notes'); db.execute('DELETE FROM cards'); db.execute('DELETE FROM revlog')
  models, decks, conf = map(json.loads, db.execute('SELECT models,decks,conf FROM col').fetchone())
  for value in models.values(): value['mod']=0
  for value in decks.values():
   value['mod']=0
   for key in ['lrnToday','newToday','revToday','timeToday']: value[key]=[0,0]
  conf['curModel']='1984700620'
  db.execute('UPDATE col SET crt=0, mod=0, scm=0, ls=0,models=?,decks=?,conf=?', tuple(json.dumps(v,sort_keys=True) for v in [models,decks,conf]))
  db.commit(); db.execute('VACUUM')
print(target)
