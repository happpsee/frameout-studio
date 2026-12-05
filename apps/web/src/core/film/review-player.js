// Runs from a downloaded ZIP, including when the recipient is offline.
(() => {
  const select = document.querySelector('#shot');
  const player = document.querySelector('video');
  const message = document.querySelector('[role=status]');
  const note = document.querySelector('#note');
  const author = document.querySelector('#author');
  const save = document.querySelector('#save');
  const reviews = [];
  let unsaved = false;
  const id = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(16)), b =>
      b.toString(16).padStart(2, '0'),
    ).join('');
  select.addEventListener('change', () => {
    player.pause();
    player.currentTime = Number(select.selectedOptions[0].dataset.at);
  });
  function selectCurrentShot() {
    if (note.value.trim()) return;
    const target = Array.from(select.options).findLast(
      option => Number(option.dataset.at) <= player.currentTime + 0.001,
    );
    if (target) select.value = target.value;
  }
  player.addEventListener('timeupdate', selectCurrentShot);
  player.addEventListener('seeked', selectCurrentShot);
  note.addEventListener('input', () => {
    select.disabled = !!note.value.trim();
    selectCurrentShot();
  });
  note.addEventListener('focus', () => player.pause());
  document.querySelector('form').addEventListener('submit', event => {
    event.preventDefault();
    const text = note.value.trim();
    if (!text || !select.value) return;
    const at = Date.now();
    const feedback = { id: id(), at, author: author.value.trim() || '审片人', text };
    reviews.push({
      id: id(),
      shotId: select.value,
      resolved: false,
      statusAt: at,
      messages: [feedback],
    });
    const item = document.createElement('li');
    item.textContent =
      select.selectedOptions[0].textContent + ' · ' + feedback.author + ' · ' + text;
    document.querySelector('ol').append(item);
    note.value = '';
    select.disabled = false;
    selectCurrentShot();
    save.disabled = false;
    unsaved = true;
    message.textContent = '意见已添加，下载文件后即可交回。';
  });
  save.addEventListener('click', () => {
    const link = document.createElement('a');
    const contents = JSON.stringify({ format: 'frameout-reviews-v1', reviews });
    const url = URL.createObjectURL(new Blob([contents], { type: 'application/json' }));
    link.href = url;
    link.download = 'frameout-reviews.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    unsaved = false;
    message.textContent = '已开始下载。请将意见文件交给制作方。';
  });
  addEventListener('beforeunload', event => {
    if (unsaved || note.value.trim()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
})();
