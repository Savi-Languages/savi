import { createContext } from "react";

export const StudioCommand = createContext<(command: string) => void>(() => {});
