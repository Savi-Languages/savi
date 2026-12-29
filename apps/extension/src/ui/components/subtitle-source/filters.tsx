import SearchIcon from '@mui/icons-material/Search';
import TextField from '@mui/material/TextField';
import React from 'react';
import type { SaviOpenSubtitlesSearchResult } from '@/savi/messages';
import type { JimakuCachedWork } from '@/lib/global-state';
import InputAdornment from '@mui/material/InputAdornment';

export interface OnlineSubtitleImportCandidate {
    name: string;
    /** Jimaku: a public URL this frame fetches itself. */
    url?: string;
    /** OpenSubtitles: already-downloaded text (the download needs the API key,
     *  which stays in the background — see SV-44). */
    content?: string;
}

/** Which catalogue the dialog is searching. Jimaku is Japanese-only and
 *  two-step (work → files); OpenSubtitles covers every language savi supports
 *  and is one step (query → files). */
export type OnlineSubtitleSource = 'jimaku' | 'opensubtitles';

export interface Props {
    open: boolean;
    onClose: () => void;
    onImport: (file: OnlineSubtitleImportCandidate) => Promise<void>;
    detectedTitleHint?: string;
    jimakuApiKey: string;
    onJimakuApiKeyChange: (jimakuApiKey: string) => void;
    jimakuSearchCategory: 'anime' | 'drama';
    onJimakuSearchCategoryChange: (category: 'anime' | 'drama') => void;
    jimakuRecentWorks: JimakuCachedWork[];
    onJimakuRecentWorksChange: (recentWorks: JimakuCachedWork[]) => void;
    /** SV-44 — OpenSubtitles, performed by the CONTENT SCRIPT on our behalf.
     *
     *  This dialog runs in a `srcdoc` iframe, which inherits the PAGE's origin
     *  and therefore has no extension APIs: `browser.runtime` is undefined here
     *  and calling it throws ("Cannot read properties of undefined"). Everything
     *  needing the extension — the search, the download, and the roaming target
     *  language the search filters by — goes over the picker bridge instead, so
     *  it arrives as callbacks. */
    onSearchOpenSubtitles: (
        query: string,
        seasonNumber?: number,
        episodeNumber?: number
    ) => Promise<{ ok: boolean; results?: SaviOpenSubtitlesSearchResult[]; errorMessage?: string }>;
    onDownloadOpenSubtitle: (
        fileId: number,
        fileName: string
    ) => Promise<{ ok: boolean; name?: string; content?: string; errorMessage?: string }>;
}

const SUPPORTED_JIMAKU_EXTENSIONS = ['.srt', '.ass'];
export const MAX_RECENT_WORKS = 10;

export const isSupportedSubtitleFile = (name: string) =>
    SUPPORTED_JIMAKU_EXTENSIONS.some((ext) => name.toLowerCase().endsWith(ext));

export const normalizeDetectedTitleHint = (hint?: string) => {
    const trimmedHint = hint?.trim() ?? '';

    if (trimmedHint.length === 0) {
        return '';
    }

    const suffixSplit = trimmedHint.split(' - ');
    if (suffixSplit.length > 1) {
        return suffixSplit[0].trim();
    }

    return trimmedHint;
};

export const FilterTextField: React.FC<{ filterString: string; onChange: (s: string) => void }> = ({
    filterString,
    onChange,
}) => {
    return (
        <TextField
            size="small"
            fullWidth
            value={filterString}
            onChange={(e) => onChange(e.target.value)}
            slotProps={{
                input: {
                    endAdornment: (
                        <InputAdornment position="end">
                            <SearchIcon fontSize="small" />
                        </InputAdornment>
                    ),
                },
            }}
        />
    );
};
