import { createContext } from 'react';

/** Workspace media base for a draft whose previews may only load workspace assets. */
export const PreviewMediaBase = createContext<string | undefined>(undefined);
