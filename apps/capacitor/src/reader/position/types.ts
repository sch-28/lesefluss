import type { SaveSource } from "../../test-hooks/reader";
import type { MoveVoice, ReadingStreak, RsvpOwner, RsvpScreen, VoiceOwner } from "./owners";

/** The reader's word and where its line sits, in px from the viewport top. Only the word is saved;
 * `opening`: a jump shows its chapter's opening (§17 C2). */
export type KeptWord = { word: number; offsetPx: number; opening?: true };

/** What a layout gives the controller; it reports input, never a position of its own accord. */
export type PositionView = {
	/** Where the reader is now: the first visible word and its line's offset. */
	sample(): KeptWord | null;
	/** The current offset of `word`'s line, or null when it is not laid out. */
	offsetOf(word: number): number | null;
	/** Shows `kept`; returns the scroll top it aims at, or null when it scrolls nothing. */
	seek(kept: KeptWord): number | null;
	/** The viewport's height in px. */
	height(): number;
	/** Scrolled as far down as it goes: the kept word cannot reach its offset (part 2 §7.1 end-of-book rule). */
	atEnd?(): boolean;
	browsePace?: import("../../pages/reader/browse-detector").BrowsePace;
};

export type PositionListener = (word: number, source: SaveSource) => void;

/** Browse starting and ending. `resumed` is the reader settling into reading at the browsed spot,
 * with the streak read there; `navigate` a committed move that ended browse. */
export type BrowseEvent =
	| { kind: "enter"; anchor: number }
	| {
			kind: "leave";
			anchor: number;
			word: number;
			how: "back" | "read" | "resumed" | "navigate";
			streak: ReadingStreak | null;
	  };

export type PositionController = import("./jump-history").JumpHistory &
	import("./auto-scroll").AutoScrolls & {
		/** The position: the browse anchor while browsing, else the kept word. */
		word(): number;
		/** The position word. After a small foreign scroll the view shows and re-seeks another one (E1). */
		kept(): KeptWord;
		/** The saved word the view left to browse, or null when not browsing. */
		browseAnchor(): KeptWord | null;
		/** Where a voice started now reads from: the view's word, or a stopped Follow-off voice's word while the view has not moved since it started. */
		listenFrom(): number;
		/** Ends a browse the way RSVP starts: like `listenFrom`, at the view's word or the stopped Follow-off voice's. */
		leaveBrowse(): void;
		/** One mount of a layout; a detach from an earlier mount is ignored. */
		attach(view: PositionView): () => void;
		press(): void;
		release(): void;
		wheel(): void;
		key(): void;
		scroll(): void;
		scrollEnd(top: number): void;
		/** The user turned a page: the new page's first word settles like the end of a scroll. */
		turn(slideMs?: number): void;
		/** A move the reader commits to (a chapter picked): shows its word at the top and saves it. */
		navigate(word: number, source: SaveSource): void;
		/** A word tapped in scroll mode: saves it (browsing: only moves the browsed spot) and keeps its line where it is, no scroll (part 2 §7.2). */
		tapWord(word: number): void;
		/** A newer position from another device: while browsing it moves only the anchor, the view stays; an aside browse's kept word moves with it, so Read here saves no older word. */
		adopt(word: number): void;
		/** A search, contents or link jump: browses there, saving nothing until the reader reads there. `offered` (Go there) browses with the voice paused too; `offsetPx`: the view shows the word there already, so nothing scrolls. */
		jump(word: number, offered?: boolean, offsetPx?: number): void;
		/** A jump to a page no word marks: browses with the position as it was, so Back returns and Read here saves nothing. False unless the view owns the position (not while RSVP or the voice holds it, playing or paused). */
		jumpAside(): boolean;
		/** Ends browse at the anchor; nothing is saved. */
		back(): void;
		/** Ends browse at the view's word and saves it. */
		readFromHere(): void;
		rsvp(screen?: RsvpScreen): RsvpOwner;
		/** `follows`: whether the view follows the spoken word (Follow the voice); read per word. */
		voice(moveVoice: MoveVoice, follows?: () => boolean): VoiceOwner;
		/** Whose playback holds the position: RSVP while it is on screen, the voice while it speaks, auto-scroll while it runs. */
		playback(): "rsvp" | "voice" | "auto" | null;
		/** Whether that playback moves on by itself: RSVP or the voice playing, not paused. */
		isPlaying(): boolean;
		/** Fonts, size, column or content changed: re-show the view's anchor (the kept word, or where a small foreign scroll moved it), never re-sample it. */
		relayout(): void;
		/** A scroll of the layout's own came to rest; the layout does not report its end. */
		rested(): void;
		/** The view stopped a scroll that read nothing (drawing began mid-glide): it shows, unsaved, where it stopped. */
		dropScroll(): void;
		/** A finger is down or a user scroll has not ended yet. */
		inGesture(): boolean;
		/** A settle is still on its way: a scroll's end in its tail, or a turn while its page slides in. */
		isSettling(): boolean;
		/** Calls `listener` once a gesture is over and its settle has saved (or a move replaced it): `flushed`
		 * when a leave, a flush or a view swap ended it. Also after input that was no gesture; returns the stop. */
		onGestureEnd(listener: (flushed: boolean) => void): () => void;
		/** Calls `listener` once RSVP exits or the voice pauses or stops, when `playback()` may have become null; returns the stop. */
		onPlaybackEnd(listener: () => void): () => void;
		subscribe(listener: PositionListener): () => void;
		onBrowse(listener: (event: BrowseEvent) => void): () => void;
		/** Saves a word RSVP or the voice holds back for its cadence, then waits for the writer. */
		flush(): Promise<boolean>;
		dispose(): Promise<void>;
	};

/** What closed a scroll: the user's own movement, the reader's own aim, nothing yet, or nobody's (part 2 §7.3). */
export type ScrollVerdict = "user" | "aimed" | "none" | "foreign";

export type Intent = {
	/** touchstart or a mouse button down. */
	press(): void;
	/** The matching touchend, touchcancel or button up. */
	release(): ScrollVerdict;
	wheel(): void;
	key(): void;
	scroll(): void;
	scrollEnd(top: number): ScrollVerdict;
	/** A scroll inside the tail of an ended user scroll: that scroll goes on. */
	resume(): void;
	/** The reader jumps to `top` (null: a word tap saves in place), cancelling open input; a scroll end there is its own, not the user's. */
	aim(top: number | null): void;
	/** The reader re-shows its word at `top` (a relayout, a read-aloud follow); wheel or key input on its way stays the user's navigation. */
	reaim(top: number): void;
	/** The aim's scroll came to rest where it aimed: a later end is not its. */
	rested(): void;
	/** A finger is down or a user scroll has not ended yet (a fling): no re-aim now. */
	inGesture(): boolean;
	/** A leave or flush takes an unended user scroll as the user's and closes its window; a resting finger scrolled nothing. */
	takeOpenScroll(): boolean;
	/** The view went away: as `takeOpenScroll`, and the presses go too, since their ends went with the view (§17 I2o). */
	detach(): boolean;
};

/** Calls `done` once the scroll an input causes has reached the page; until then the armed quiet cannot run out. */
export type AfterInputFrames = (done: () => void) => void;
