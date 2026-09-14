#!/usr/bin/env python3
"""Read an Anki SQLite collection without modifying it; export Japanese study evidence.
Upload the resulting JSON to authenticated PUT /v2/watch-review/knowledge.
A sentence remains a sentence: this exporter never declares all its words known.
"""
import argparse, html, json, re, sqlite3, time
from pathlib import Path
from html.parser import HTMLParser
class Field(HTMLParser):
    def __init__(self):
        super().__init__();self.parts=[];self.targets=[];self.bold=[];self.hidden=0
    def handle_starttag(self,tag,attrs):
        if tag in ('rt','rp','script','style'):self.hidden+=1
        if tag in ('b','strong'):self.bold.append([])
        if tag=='br' and not self.hidden:self.parts.append(' ')
    def handle_endtag(self,tag):
        if tag in ('rt','rp','script','style'):self.hidden=max(0,self.hidden-1)
        if tag in ('b','strong') and self.bold:self.targets.append(''.join(self.bold.pop()))
    def handle_data(self,s):
        if self.hidden:return
        self.parts.append(s)
        for target in self.bold:target.append(s)
def clean(s):
    s=re.sub(r'\[[^\]]*\]','',html.unescape(s));return re.sub(r'\s+',' ',s).strip()
def extract(names,values):
    fields={n.lower():v for n,v in zip(names,values)}
    preferred=['expression','word','vocabulary','target word','headword','front','sentence','text']
    for name in preferred:
        raw=fields.get(name,'');f=Field();f.feed(raw)
        targets=[clean(t) for t in f.targets]+[clean(t) for t in re.findall(r'\{\{c\d+::(.*?)(?:::[^}]*)?\}\}',raw)]
        targets=[t for t in dict.fromkeys(targets) if re.search('[\u3040-\u30ff\u3400-\u9fff]',t) and len(t)<=500]
        if targets:return [(t,'highlighted target') for t in targets]
        whole=clean(''.join(f.parts))
        if whole and len(whole)<=500 and re.search('[\u3040-\u30ff\u3400-\u9fff]',whole):
            return [(whole,'explicit expression' if name in preferred[:5] else 'whole card prompt')]
    return []
def export(collection):
    c=sqlite3.connect(collection.resolve().as_uri()+'?mode=ro',uri=True)
    c.create_collation('unicase',lambda a,b:(a.casefold()>b.casefold())-(a.casefold()<b.casefold()))
    fields={}
    for ntid,ordinal,name in c.execute('SELECT ntid,ord,name FROM fields ORDER BY ntid,ord'):fields.setdefault(ntid,[]).append(name)
    rows={}
    for nid,ivl,queue,typ,reps in c.execute('SELECT nid,ivl,queue,type,reps FROM cards'):
        rows.setdefault(nid,[]).append((ivl,queue,typ,reps))
    entries=[]
    for nid,mid,flds in c.execute('SELECT id,mid,flds FROM notes'):
        cards=rows.get(nid,[])
        if not cards:continue
        active=[v for v in cards if v[1]!=-1];best=max(active or cards,key=lambda v:(v[2]==2,v[0]))
        for text,method in extract(fields.get(mid,[]),flds.split('\x1f')):
            entries.append(dict(text=text,method=method,intervalDays=max(0,best[0]),suspended=not active,reviewed=best[2]==2 and best[3]>0))
    c.close()
    return dict(lang='ja',observedAtMs=int(time.time()*1000),entries=entries)
if __name__=='__main__':
    ap=argparse.ArgumentParser(description=__doc__);ap.add_argument('collection',type=Path);ap.add_argument('output',type=Path);args=ap.parse_args()
    data=export(args.collection);args.output.write_text(json.dumps(data,ensure_ascii=False,indent=2));args.output.chmod(0o600)
    print(f'Exported {len(data["entries"])} study targets; Anki unchanged.')
