export const make = () => new Function('x', { handler: 'ghost.handler', code: Code.fromAsset('lambda') });
