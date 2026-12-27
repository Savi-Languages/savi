#!/usr/bin/env python3
"""Convert the frozen vocabulary baseline into a one-time Savi import.
No Anki access, network requests or database writes. Inspect the output before
PUT /v2/watch-review/baseline using the intended account and environment.
"""
import argparse
import json
from pathlib import Path

def convert(baseline, overrides=None):
    evidence={e['id']:e for e in baseline.get('evidence',[])}
    rows=[]
    for r in baseline['records']:
        if r['kind']=='sentence' or r['status'] not in ('confirmed_known','established_prior_study'):
            continue
        if r['status']=='confirmed_known':
            meaning=r['confirmation']['meaningScope'];source='confirmed'
        else:
            examples=[evidence[e] for e in r.get('direct',[]) if e in evidence]
            meaning='Previously studied target. Evidence does not establish every dictionary sense. '+ '\n'.join(
                f"Prompt: {e.get('prompt','')} Answer: {e.get('answer','')}" for e in examples[:2])
            source='established_prior_study'
        rows.append({'id':'seed:'+r['id'],'forms':list(dict.fromkeys([r['term']]+r.get('aliases',[])))[:30], 'meaning':meaning.encode('utf-8')[:4000].decode('utf-8',errors='ignore'), 'source':source,'points':[]})
    for n,family in enumerate((overrides or {}).get('familyConfirmations',[])):
        rows.append({'id':f'family:{n}','forms':family['members'],'meaning':family['meaningScope'],'source':'confirmed','points':[]})
    return {'records':rows}

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('baseline',type=Path);p.add_argument('--overrides',type=Path);p.add_argument('--output',required=True,type=Path);args=p.parse_args()
    data=convert(json.loads(args.baseline.read_text()),json.loads(args.overrides.read_text()) if args.overrides else None)
    args.output.write_text(json.dumps(data,ensure_ascii=False,indent=2));args.output.chmod(0o600)
    print(f"Prepared {len(data['records'])} scoped vocabulary records; no network or database writes.")
