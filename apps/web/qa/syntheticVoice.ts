// Exercise vocabulary flows without relying on OS voice packs.
export function installFixtureVoice() {
  const synth = window.speechSynthesis;
  if (
    synth &&
    !synth.getVoices().some((voice) => /^ja(?:-|$)/i.test(voice.lang))
  ) {
    const voice = {
      lang: "ja-JP",
      name: "Synthetic Japanese",
      localService: true,
    };
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: Object.assign(new EventTarget(), {
        getVoices: () => [voice],
        speak: () => {},
        cancel: () => {},
      }),
    });
  }
}
