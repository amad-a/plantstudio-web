// Fullscreen for the picture (plant-lab.html and arrange.html): the stage (pictures and
// their view buttons) fills the screen on black. If the browser won't go fullscreen, it
// fills the window instead. The canvas is scaled up by CSS size, not object-fit, so its box
// is exactly the picture and dragging, zooming and clicking still map to the right pixels.
// Esc, F or the button leaves.

export function setupFullscreen(stage, button) {
  const isFull = () => document.fullscreenElement === stage || stage.classList.contains('filled');
  const canvases = () => [...stage.querySelectorAll('.view:not([hidden]) canvas')];
  function size() {
    const full = isFull();
    const shown = canvases();
    for (const canvas of shown) {
      if (!full) { canvas.style.removeProperty('width'); canvas.style.removeProperty('height'); continue; }
      const k = Math.min(window.innerWidth / shown.length / canvas.width, window.innerHeight / canvas.height);
      canvas.style.width = `${Math.floor(canvas.width * k)}px`;
      canvas.style.height = `${Math.floor(canvas.height * k)}px`;
    }
    document.documentElement.classList.toggle('picture-full', full);
    button.textContent = full ? '⛶ Exit' : '⛶';
    button.title = full ? 'Leave fullscreen (Esc or F)' : 'Fullscreen (F)';
  }
  function toggle() {
    if (document.fullscreenElement === stage) return document.exitFullscreen();
    if (stage.classList.contains('filled')) { stage.classList.remove('filled'); return size(); }
    const fill = () => { stage.classList.add('filled'); size(); };
    if (!stage.requestFullscreen) return fill();
    stage.requestFullscreen().catch(fill);
  }
  button.addEventListener('click', toggle);
  document.addEventListener('fullscreenchange', size);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && stage.classList.contains('filled')) { stage.classList.remove('filled'); size(); }
  });
  window.addEventListener('resize', () => { if (isFull()) size(); });
  size();
  // The pictures change size (another picture size, Compare on or off): call this after.
  return { toggle, size: () => { if (isFull()) size(); } };
}
