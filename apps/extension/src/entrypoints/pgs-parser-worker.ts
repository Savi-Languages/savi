import { onMessage } from '@/lib/subtitle-reader/pgs-parser-worker';

export default defineUnlistedScript(() => {
    onMessage();
});
