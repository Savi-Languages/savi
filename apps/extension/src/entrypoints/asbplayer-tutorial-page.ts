import { VideoData } from '@/lib';

export default defineUnlistedScript(() => {
    document.addEventListener('asbplayer-get-synced-data', () => {
        const response: VideoData = {
            error: '',
            basename: 'Savi Tutorial',
            subtitles: [
                {
                    id: '1',
                    label: 'Savi Tutorial',
                    language: 'en',
                    url: '/assets/tutorial.srt',
                    extension: 'srt',
                },
            ],
        };
        document.dispatchEvent(new CustomEvent('asbplayer-synced-data', { detail: response }));
    });
});
