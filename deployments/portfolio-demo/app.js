const clock = document.getElementById("clock");
if (clock) {
  const update = () => { clock.textContent = new Date().toLocaleTimeString(); };
  update();
  setInterval(update, 1000);
}
