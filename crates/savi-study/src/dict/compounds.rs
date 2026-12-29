use super::*;

/// Greedily merge adjacent tokens whose concatenated surface is a JMdict
/// headword, repairing analyzer over-segmentation of compounds. IPADIC splits
/// 理事長選 into 理事 + 長 + 選, but 理事長 IS a JMdict entry, so hovering any part should
/// resolve 理事長 ("board chairman") rather than the bare fragment 長. The merged
/// token's text is the exact concatenation — so the surfaces still reproduce
/// the line (the hover-offset invariant from
/// [`annotate_line`](crate::annotate::annotate_line) holds) — and its reading
/// is the concatenation of the parts' furigana.
///
/// **Japanese only**, and `lang` is why this takes an argument at all. The
/// whole job is repairing *IPADIC's* segmentation against *JMdict*, so for any
/// other language it is at best wasted lookups and at worst a silent fusion of
/// two real words. Nothing in JMdict currently collides with French or German
/// output — space gaps break most runs, and a probe of plausible
/// punctuation-joined candidates (`l'ami`, `E-Mail`, `peut-etre`) found no
/// headwords — so this closes a latent trap rather than a live bug. Two
/// Latin-script languages arriving at these routes (SV-33) is exactly when a
/// latent trap stops being theoretical.
pub fn merge_compounds(
    lang: &str,
    tokens: Vec<AnnotatedToken>,
) -> Vec<AnnotatedToken> {
    if lang != "ja" {
        return tokens;
    }
    // longest compound (in tokens) we'll try to rebuild
    const MAX_MERGE: usize = 4;
    let mut out: Vec<AnnotatedToken> = Vec::with_capacity(tokens.len());
    let mut i = 0;
    while i < tokens.len() {
        // Longest run starting at i (>= 2 tokens) whose concatenation is a
        // headword.
        let mut end = i + 1; // exclusive; default = no merge (token i alone)
        let mut surface = tokens[i].text.clone();
        for n in 1..MAX_MERGE {
            let Some(tok) = tokens.get(i + n) else { break };
            if tok.text.trim().is_empty() {
                break; // never merge across a phrase-boundary gap
            }
            surface.push_str(&tok.text);
            if is_headword(&surface) {
                end = i + n + 1;
            }
        }
        if end > i + 1 {
            let text: String =
                tokens[i..end].iter().map(|t| t.text.as_str()).collect();
            let reading = if contains_kanji(&text) {
                Some(
                    tokens[i..end]
                        .iter()
                        .map(|t| {
                            t.reading.clone().unwrap_or_else(|| t.text.clone())
                        })
                        .collect::<String>(),
                )
            } else {
                None
            };
            out.push(AnnotatedToken {
                text: text.clone(),
                reading,
                lemma: Some(text),
            });
            i = end;
        } else {
            out.push(tokens[i].clone());
            i += 1;
        }
    }
    out
}
