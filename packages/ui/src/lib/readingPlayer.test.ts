import { describe, it, expect, vi, afterEach } from 'vitest';
import { ReadingPlayer } from './readingPlayer';
class AudioStub extends EventTarget {
 currentTime=0;duration=20;playbackRate=1;preservesPitch=false;paused=true;ended=false;
 async play(){this.paused=false;this.dispatchEvent(new Event('play'));this.dispatchEvent(new Event('playing'));}
 pause(){this.paused=true;this.dispatchEvent(new Event('pause'));}
}
const sentences=[{text:'A',startMs:1000,endMs:3000},{text:'B',startMs:4000,endMs:7000}];
afterEach(()=>vi.useRealTimers());
describe('reading audio',()=>{
 it('replays the current sentence, restores slow replay speed, and honors silence',async()=>{
 const audio=new AudioStub(),p=new ReadingPlayer(audio as unknown as HTMLAudioElement,sentences);p.setRate(1.5);p.seek(5500);
 await p.replay(true);expect(audio.currentTime).toBe(4);expect(audio.playbackRate).toBe(.75);
 audio.currentTime=7.1;p.tick();expect(audio.paused).toBe(true);expect(audio.playbackRate).toBe(1.5);expect(p.snapshot().active).toBe(-1);p.dispose();
 });
 it('pauses intensive listening at each sentence and continues at the next real start',async()=>{
 const audio=new AudioStub(),p=new ReadingPlayer(audio as unknown as HTMLAudioElement,sentences);p.setIntensive(true);await p.play();
 audio.currentTime=3.1;p.tick();expect(audio.paused).toBe(true);expect(p.snapshot().waiting).toBe(true);
 await p.play();expect(audio.currentTime).toBe(4);audio.currentTime=7.1;p.tick();expect(audio.paused).toBe(true);p.dispose();
 });
 it('expires sleep by wall clock after background suspension and clears audio holds on disposal',async()=>{
 vi.useFakeTimers();const audio=new AudioStub(),release=vi.fn(),hold=vi.fn(()=>release),p=new ReadingPlayer(audio as unknown as HTMLAudioElement,sentences,hold);
 await p.play();p.setSleep(5);vi.setSystemTime(Date.now()+6*60_000);p.tick();expect(audio.paused).toBe(true);expect(p.snapshot().sleepUntil).toBeNull();expect(release).toHaveBeenCalledTimes(1);
 await p.play();p.dispose();expect(audio.paused).toBe(true);expect(release).toHaveBeenCalledTimes(2);expect(vi.getTimerCount()).toBe(0);
 });
 it('does not leave a playing state after autoplay rejection',async()=>{
 const audio=new AudioStub();audio.play=async()=>{throw Error('gesture required');};const p=new ReadingPlayer(audio as unknown as HTMLAudioElement,sentences);
 await expect(p.play()).rejects.toThrow('gesture required');expect(p.snapshot().playing).toBe(false);p.dispose();
 });
});
