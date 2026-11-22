/**
 * A saved web page as the app's URL import and the extension's server import
 * both receive it: an article with every kind of styling the reader shows,
 * plus page furniture, scripts and resources that must never be fetched.
 */
export const ARTICLE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<title>The River Notes | Example Site</title>
<meta name="author" content="Ada Example">
<link rel="stylesheet" href="https://tracker.example/style.css">
<script src="https://tracker.example/t.js"></script>
<style>@import url("https://tracker.example/import.css"); .lead { font-style: italic }</style>
</head>
<body>
<nav><a href="/">Home</a> <a href="/about">About</a></nav>
<article>
<h1>The River Notes</h1>
<p class="byline">By Ada Example</p>
<p>The river starts in the hills above the town and runs for <em>forty kilometres</em> before it reaches the sea. Every spring the snow melts and the water rises over the stones of the old ford, and every autumn it falls back again.</p>
<h2>What the ferryman said</h2>
<p>He told us the crossing was <strong>never safe after dark</strong>, and that the current under the bridge pulls harder than it looks from the bank. We wrote down what he said, word for word, so that nobody could argue about it later.</p>
<blockquote><p>Keep to the left of the pillars, and do not trust the calm water.</p></blockquote>
<ul><li>Bring a rope that is long enough.</li><li>Check the level at the stone marker.</li></ul>
<ol><li>Leave before noon.</li><li>Return before the light goes.</li></ol>
<p>The gauge reads its level with <code>level = stone - mark</code>, which every guide learns on the first day. A <a href="https://example.org/gauges">longer guide</a> covers the gauges, and a <a href="javascript:alert(1)">script link</a> must never become a link.</p>
<pre><code>stone 4.2
mark  1.1</code></pre>
<img src="https://tracker.example/pixel.png" alt="">
<iframe src="https://tracker.example/frame.html"></iframe>
<p>By the end of the summer the river was low enough to walk across, and the children of the town spent whole afternoons on the dry stones in the middle of it.</p>
</article>
<footer><p>Copyright Example Site</p></footer>
<script>window.parent.postMessage("ran", "*")</script>
</body>
</html>`;

/** Words of the article text that every import must keep. */
export const ARTICLE_WORDS = [
	"forty",
	"kilometres",
	"ferryman",
	"never",
	"dark",
	"pillars",
	"rope",
	"marker",
	"noon",
	"light",
	"level",
	"guide",
	"script",
	"stone",
	"afternoons",
];
