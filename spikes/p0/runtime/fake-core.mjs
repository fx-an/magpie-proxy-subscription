// Synthetic child: no network, files, Magpie or real proxy kernel.
process.send?.({ ready: true });
setInterval(() => {}, 1000);
