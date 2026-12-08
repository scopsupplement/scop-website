/* Scōp banners (v52): the offer bar opens the 15% pop-up where the page has it,
   otherwise it goes to the homepage with the pop-up open. */
(function () {
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('.announce__link');
    if (!a) return;
    if (typeof window.scopOpenOffer === 'function') { e.preventDefault(); window.scopOpenOffer(); }
  });
})();
