import { createContext } from "react";

/** False until the pages are open, while they are drawn on and while a reader sheet lies over them. */
export const PagesFreeContext = createContext(true);
