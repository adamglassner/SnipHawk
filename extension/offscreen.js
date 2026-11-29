// Reads the clipboard for the [[%p]] macro (service workers can't touch the clipboard).
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || msg.type !== 'offscreen-read-clipboard') return;
  const ta = document.getElementById('clip');
  ta.value = '';
  ta.focus();
  let text = '';
  try {
    document.execCommand('paste');
    text = ta.value;
  } catch (e) {
    text = '';
  }
  reply({ text });
});
