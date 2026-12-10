export class SearchProviderAdapter {
  constructor({ id, displayName, focusModes = [] }) {
    if (new.target === SearchProviderAdapter) {
      throw new TypeError('SearchProviderAdapter is an interface and cannot be instantiated');
    }
    if (!id || !displayName) throw new TypeError('Provider id and displayName are required');
    this.id = id;
    this.displayName = displayName;
    this.focusModes = Object.freeze([...focusModes]);
  }

  get enabled() {
    return true;
  }

  supports(focusMode) {
    return this.focusModes.includes(focusMode);
  }

  async search(_request, _context = {}) {
    throw new Error(`${this.constructor.name}.search(request, context) is not implemented`);
  }
}
