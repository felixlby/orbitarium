const intro=document.getElementById('orbit-intro');

// Called by the renderer only after the first scene has actually been drawn.
// Later catalog swaps and imports keep their normal status UI.
export async function finishStartup() {
  if (!intro?.isConnected || intro.dataset.ready) return;
  intro.dataset.ready='true';
  intro.classList.remove('failed');
  const trace=intro.querySelector('.intro-trace').getAnimations()[0];
  if (trace && trace.playState!=='finished') {
    intro.classList.add('quick');
    await trace.finished.catch(()=>{}); // Reduced motion can cancel a running animation.
  }
  if (intro.classList.contains('failed')) return;
  intro.classList.add('leaving');
  const fade=intro.getAnimations()[0];
  if (fade) await fade.finished.catch(()=>{});
  if (intro.classList.contains('failed')) return;
  const status=intro.querySelector('[role="status"]');
  status.hidden=true;
  document.getElementById('startup-status-home').replaceWith(status);
  intro.remove();
}

export function startupFailed() {
  if (!intro?.isConnected) return;
  intro.classList.add('failed');
  intro.classList.remove('leaving','quick');
  intro.querySelector('[role="status"]').hidden=false;
}
