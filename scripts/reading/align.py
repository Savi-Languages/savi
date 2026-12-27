"""Savi local acoustic alignment worker. Called with a private job directory.
No credentials, cloud writes, shell commands, or fabricated proportional times.
"""
import argparse
import json
import os
from pathlib import Path


def write_json(path, value):
    temp = path.with_suffix('.tmp')
    with open(temp, 'w', encoding='utf-8') as out:
        json.dump(value, out, ensure_ascii=False)
    os.chmod(temp, 0o600)
    os.replace(temp, path)


def matched_sentences(texts, segments):
    """Keep original text; only attach times when model segments match in order."""
    output = []
    cursor = 0
    for text in texts:
        target = ''.join(text.split())
        matched = None
        for i in range(cursor, min(cursor + 3, len(segments))):
            if ''.join(segments[i]['text'].split()) == target:
                matched = segments[i]
                cursor = i + 1
                break
        row = {'text': text}
        if matched:
            start, end = round(matched['start'] * 1000), round(matched['end'] * 1000)
            if start >= 0 and end > start:
                row.update(startMs=start, endMs=end)
                words = []
                offset = 0
                for word in matched.get('words', []):
                    surface = word['word'].strip()
                    at = text.find(surface, offset) if surface else -1
                    a, b = round(word['start'] * 1000), round(word['end'] * 1000)
                    if at >= 0 and start <= a < b <= end:
                        words.append({'text': surface, 'startMs': a, 'endMs': b})
                        offset = at + len(surface)
                if words:
                    row['words'] = words
        output.append(row)
    return output


def main(job):
    request = json.loads((job / 'request.json').read_text())
    status = lambda **kwargs: write_json(job / 'status.json', kwargs)
    try:
        import stable_whisper
        import torch
        torch.set_num_threads(4)
        status(state='running', message='Loading the local alignment model')
        model = stable_whisper.load_model(request['model'], device='cpu')
        def progress(done, total):
            status(state='running', message='Aligning audio to the supplied text', progress=min(99, round(100 * done / max(total, 1))))
        result = model.align(str(job / 'audio'), '\n'.join(request['sentences']), language=request['lang'], original_split=True, verbose=None, progress_callback=progress)
        if result is None:
            raise ValueError('No alignment returned. Check that the audio matches the text.')
        sentences = matched_sentences(request['sentences'], result.to_dict()['segments'])
        aligned = sum('startMs' in s for s in sentences)
        if not aligned:
            raise ValueError('Audio and supplied text did not align. Import the text without timing or try matching audio.')
        write_json(job / 'result.json', {'sentences': sentences, 'aligned': aligned, 'total': len(sentences)})
        status(state='done', message=f'Aligned {aligned} of {len(sentences)} passages', progress=100)
    except Exception as error:
        status(state='failed', message=str(error)[:1000])
        raise


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--job-dir', required=True)
    main(Path(parser.parse_args().job_dir))
