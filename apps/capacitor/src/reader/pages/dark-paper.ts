import { createContext, useContext } from "react";

/** Whether the page around is paper that the Dark page colours turned dark. */
export const DarkPaper = createContext(false);

export const useIsOnDarkPaper = () => useContext(DarkPaper);
