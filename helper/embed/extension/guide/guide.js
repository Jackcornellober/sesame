const from = new URLSearchParams(location.search).get('path') || decodeURIComponent(location.pathname).replace(/\/guide\/[^/]*$/, '').replace(/^\/(?=[A-Z]:)/i, '');
document.querySelector('#p').textContent = /^[A-Z]:/i.test(from) ? from.replace(/\//g, '\\') : from;
for (const b of document.querySelectorAll('[data-c]')) {
  b.onclick = async () => {
    const box = document.querySelector(`#${b.dataset.c}`);
    try { await navigator.clipboard.writeText(box.textContent); } catch { getSelection().selectAllChildren(box); document.execCommand('copy'); }
    b.textContent = 'Copied';
    setTimeout(() => { b.textContent = 'Copy'; }, 1800);
  };
}
