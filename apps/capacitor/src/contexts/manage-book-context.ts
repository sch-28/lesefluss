import { createContext } from "react";
import type { Book } from "@/services/db/schema";

/**
 * Opens the library's book actions for the reader's ⋯ "Manage book…". The route
 * provides it: the actions pull in the whole app, which no reader module may import.
 */
export const ManageBookContext = createContext<((book: Book) => void) | null>(null);
