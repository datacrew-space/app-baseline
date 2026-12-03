// The button does nothing until this module has run; data-hydrated says when it has.
const button = document.querySelector("#inc");
const count = document.querySelector("#count");
let value = 0;
button.addEventListener("click", () => {
  value += 1;
  count.textContent = `count: ${value}`;
});
button.dataset.hydrated = "true";
