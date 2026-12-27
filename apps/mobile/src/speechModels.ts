// Immutable upstream weights. Native whitelists verify each selected model ID.
export const SPEECH_MODEL_REVISION = "5359861c739e955e79d9a303bcbc70fb988958b1";
export const speechModels = [
  {
    id: "native-tiny",
    label: "Tiny · 74 MiB",
    filename: "ggml-tiny.bin",
    bytes: 77691713,
  },
  {
    id: "native-tiny-q5",
    label: "Tiny · Q5 · 31 MiB",
    filename: "ggml-tiny-q5_1.bin",
    bytes: 32152673,
  },
  {
    id: "native-small",
    label: "Small · Q5 · 181 MiB",
    filename: "ggml-small-q5_1.bin",
    bytes: 190085487,
  },
  {
    id: "native-medium",
    label: "Medium · Q5 · 514 MiB",
    filename: "ggml-medium-q5_0.bin",
    bytes: 539212467,
  },
  {
    id: "native-turbo",
    label: "Large Turbo · Q5 · 547 MiB",
    filename: "ggml-large-v3-turbo-q5_0.bin",
    bytes: 574041195,
  },
] as const;
export function speechModel(id: string) {
  const model = speechModels.find((model) => model.id === id);
  if (!model) throw Error("Choose an available on-device speech model.");
  return model;
}
