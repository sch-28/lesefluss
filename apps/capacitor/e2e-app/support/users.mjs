/**
 * Accounts seeded into the throwaway database before the server starts. They
 * are verified and have a password, so the real /login page signs them in.
 */
export const PASSWORD = "e2e-app-password";

/** @type {Record<string, { id: string; name: string; email: string; handle: string | null }>} */
export const USERS = {
	/** Creates the invite link. */
	ada: { id: "e2e-ada", name: "Ada", email: "ada@e2e.lesefluss.test", handle: "ada_e2e" },
	/** Redeems it, signed out at first. */
	bea: { id: "e2e-bea", name: "Bea", email: "bea@e2e.lesefluss.test", handle: "bea_e2e" },
	/** Friends in one buddy read, for the live board. */
	cy: { id: "e2e-cy", name: "Cy", email: "cy@e2e.lesefluss.test", handle: "cy_e2e" },
	dee: { id: "e2e-dee", name: "Dee", email: "dee@e2e.lesefluss.test", handle: "dee_e2e" },
	/** Flips the website's social toggles. */
	eve: { id: "e2e-eve", name: "Eve", email: "eve@e2e.lesefluss.test", handle: "eve_e2e" },
	/** Signs in from onboarding and on the website's link-device page. */
	fay: { id: "e2e-fay", name: "Fay", email: "fay@e2e.lesefluss.test", handle: null },
	/** Exports a backup that hal, a fresh account, restores. */
	gus: { id: "e2e-gus", name: "Gus", email: "gus@e2e.lesefluss.test", handle: null },
	hal: { id: "e2e-hal", name: "Hal", email: "hal@e2e.lesefluss.test", handle: null },
	/** Reads one book on two devices: the reading-position sync specs. */
	ivy: { id: "e2e-ivy", name: "Ivy", email: "ivy@e2e.lesefluss.test", handle: null },
	/** The same, with one device's clock running ahead. */
	jay: { id: "e2e-jay", name: "Jay", email: "jay@e2e.lesefluss.test", handle: null },
};

export const DB_PREFIX = "lesefluss_e2e_app_";
