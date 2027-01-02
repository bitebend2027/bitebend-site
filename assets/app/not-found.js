// A cart added since the cart pages were last built has no page yet:
// open it in the live map page instead.
(function () {
  var match = location.pathname.match(/^\/carts\/([a-z0-9-]+)\/?$/);
  if (match) location.replace("/carts/#cart/" + match[1]);
})();
