import { describe, it } from 'vitest';

function installTimers() {
  return {};
}

describe('guards', () => {
  it('keeps a generic type-test function', () => {
    // A generic function is a type test: its body must type-check
    // even though it never runs — deleting it silently drops the
    // assertion (batch 81, the date-fns `_test` shape).
    function _test<T extends Date>(arg: T) {
      return String(arg);
    }
  });

  it('keeps a rest-stripped binding', () => {
    // Removing the named binding puts the property back into the
    // rest object (batch 81, the umami `_accessCode` shape).
    const team = { accessCode: 'x', name: 'n' };
    const { accessCode: _accessCode, ...rest } = team;
    void rest;
  });

  it('keeps a call-init local', () => {
    // The call installs something (fake timers); deleting the
    // declaration removes the call (batch 81, the nestjs `clock`).
    const clock = installTimers();
  });

  it('keeps an annotated type-assertion local', () => {
    // An explicit type annotation is a type assertion: deleting the
    // declaration removes the check that the initializer has that
    // type (batch 81, the date-fns `_assign` shape).
    const _assign: boolean = true;
  });

  it('flags a plain dead local', () => {
    const dead = 1;
  });

  it('flags an undecorated dead nested function', () => {
    function neverCalled() {
      return 1;
    }
  });
});
