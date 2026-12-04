// The parts of CodeMirror 6 the Git panel uses, as one global: window.CM.
// Rebuild frontend/vendor/codemirror.js with scripts/codemirror/build.sh.
export { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, highlightSpecialChars } from '@codemirror/view';
export { EditorState, Compartment } from '@codemirror/state';
export { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
export { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
export { syntaxHighlighting, HighlightStyle, indentOnInput, bracketMatching, StreamLanguage } from '@codemirror/language';
export { tags } from '@lezer/highlight';
export { MergeView, unifiedMergeView, goToNextChunk, goToPreviousChunk, getChunks } from '@codemirror/merge';
export { javascript } from '@codemirror/lang-javascript';
export { json } from '@codemirror/lang-json';
export { css } from '@codemirror/lang-css';
export { html } from '@codemirror/lang-html';
export { markdown } from '@codemirror/lang-markdown';
export { go } from '@codemirror/lang-go';
export { python } from '@codemirror/lang-python';
export { yaml } from '@codemirror/lang-yaml';
export { shell } from '@codemirror/legacy-modes/mode/shell';
