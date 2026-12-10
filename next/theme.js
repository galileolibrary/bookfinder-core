// theme.js — runs in <head>, before the page paints, so a school's colors and
// title appear immediately instead of flashing the defaults.
(function(){
  var c = window.BOOKFINDER_CONFIG || {};
  if (c.title) document.title = c.title;
  var colors = c.colors || {};
  for (var k in colors) {
    if (Object.prototype.hasOwnProperty.call(colors, k)) document.documentElement.style.setProperty(k, colors[k]);
  }
})();
