import { onMessage } from '@/lib/audio-clip/mp3-encoder-worker';

export default defineUnlistedScript(() => {
    onMessage();
});
