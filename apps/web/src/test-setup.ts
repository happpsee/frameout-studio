// The existing UI fixtures exercise the Chinese locale. Language tests set their own preferences.
Object.defineProperty(navigator, 'languages', { configurable: true, value: ['zh-CN'] });

// jsdom leaves out a few browser APIs that Radix UI calls when a menu opens.
const element = Element.prototype;
element.hasPointerCapture ??= () => false;
element.setPointerCapture ??= () => {};
element.releasePointerCapture ??= () => {};
element.scrollIntoView ??= () => {};
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
