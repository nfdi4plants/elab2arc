/* microdiff v1.6.0 (MIT License, Copyright (c) 2021 AsyncBanana) */
(function (root) {
  'use strict';
  const richTypes = ['Date', 'RegExp', 'String', 'Number'];
  const temporalTypes = Object.getOwnPropertyNames(globalThis.Temporal || {});

  function diff(obj, newObj, options = { cyclesFix: true }, _stack = []) {
    const diffs = [];
    const isObjArray = Array.isArray(obj);
    for (const key in obj) {
      const value = obj[key];
      const path = isObjArray ? +key : key;
      if (!(key in newObj)) {
        diffs.push({
          type: 'REMOVE',
          path: [path],
          oldValue: value,
        });
        continue;
      }
      const newValue = newObj[key];
      const areCompatibleObjects = typeof value === 'object' &&
        typeof newValue === 'object' &&
        Array.isArray(value) === Array.isArray(newValue);
      const objConstructor = areCompatibleObjects && value
        ? Object.getPrototypeOf(value)?.constructor?.name
        : undefined;
      if (value &&
        newValue &&
        areCompatibleObjects &&
        !richTypes.includes(objConstructor) &&
        !temporalTypes.includes(objConstructor) &&
        (!options.cyclesFix || !_stack.includes(value))) {
        if (options.cyclesFix) {
          _stack.push(value);
        }
        const subDiffs = diff(value, newValue, options, _stack);
        if (options.cyclesFix) {
          _stack.pop();
        }
        for (const subDiff of subDiffs) {
          subDiff.path.unshift(path);
          diffs.push(subDiff);
        }
      } else if (!(Object.is(value, newValue) ||
        (temporalTypes.includes(objConstructor) &&
          String(value) === String(newValue)) ||
        (richTypes.includes(objConstructor) &&
          (isNaN(value) ? value + '' === newValue + '' : +value === +newValue)))) {
        diffs.push({
          path: [path],
          type: 'CHANGE',
          value: newValue,
          oldValue: value,
        });
      }
    }
    const isNewObjArray = Array.isArray(newObj);
    for (const key in newObj) {
      if (!(key in obj)) {
        diffs.push({
          type: 'CREATE',
          path: [isNewObjArray ? +key : key],
          value: newObj[key],
        });
      }
    }
    return diffs;
  }

  diff.default = diff;
  root.microdiff = diff;
  if (typeof module !== 'undefined' && module.exports) module.exports = diff;
})(typeof window !== 'undefined' ? window : globalThis);
