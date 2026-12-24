// Only the launch from Core continues automatically. Standalone previews remain interactive.
if (window.top === window && new URLSearchParams(location.search).get("from") === "core") {
  const enter = () => location.replace("/?from=voyage");
  document.querySelector("#skip").onclick = enter;
  document.querySelector("footer").hidden = true;
  document.querySelector("nav").hidden = true;
  document.querySelector("canvas").style.pointerEvents = "none";
  window.addEventListener("voyage:complete", enter, { once: true });
  // Allow entry even on PCs without WebGL.
  window.setTimeout(enter, 15000);
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) enter();
}
