// OrbitControls owns the overview. Only the roaming mode captures and consumes drags.
export function bindRoamGestures(canvas, callbacks) {
  const view = canvas.ownerDocument.defaultView;
  const listeners = new AbortController();
  const active = new Map();
  let roaming = Boolean(callbacks.isRoaming());
  let previousTap = null;
  let lastTouch = null;
  let lastMouseDown = -Infinity;
  let mouseClicks = [];
  let pairBeforeMove = null;
  let pairFrame = null;
  let driveContact = null;
  let actionContact = null, crouchTimer = null;
  let flightTap = null;
  const now = () => view.performance.now();
  const locked = () => canvas.ownerDocument.pointerLockElement === canvas;

  function consume(event) {
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
  }

  function release(contact) {
    if (contact.captured && canvas.hasPointerCapture(contact.id)) {
      canvas.releasePointerCapture(contact.id);
    }
  }

  function cancelFrame() {
    if (pairFrame !== null) view.cancelAnimationFrame(pairFrame);
    pairFrame = null;
  }

  function clear() {
    cancelFrame();
    endAction();
    callbacks.edgeTurn?.(0);
    if (driveContact) callbacks.drive(0, 0);
    driveContact = null;
    flightTap = null;
    pairBeforeMove = null;
    previousTap = null;
    mouseClicks = [];
    const contacts = [...active.values()];
    active.clear();
    contacts.forEach(release);
  }

  function syncMode() {
    const current = Boolean(callbacks.isRoaming());
    if (current !== roaming) {
      clear();
      roaming = current;
    }
    return current;
  }

  function changeView(x, y) {
    if (syncMode()) callbacks.reset();
    else callbacks.activateAt(x, y);
    syncMode();
  }

  function touchPair() {
    if (driveContact || active.size !== 2) return null;
    const [a, b] = active.values();
    if (a.type !== 'touch' || b.type !== 'touch') return null;
    return {
      x: (a.x + b.x) * .5,
      y: (a.y + b.y) * .5,
      gap: Math.hypot(a.x - b.x, a.y - b.y),
    };
  }

  // A stationary hold lets the same surface keep its normal one-finger look
  // and two-finger pan/pinch. The resting position becomes a floating origin.
  function armDrive(contact, time) {
    if (!callbacks.drive || active.size !== 1 || !contact?.driveEligible ||
        !contact.canTap || time - contact.time < 220) return;
    driveContact = contact;
    contact.canTap = false;
    previousTap = null;
    pairBeforeMove = null;
  }

  function driveFrom(contact) {
    const dx = contact.x - contact.startX, dy = contact.y - contact.startY;
    const distance = Math.hypot(dx, dy);
    const radius = Math.max(36, Math.min(72, canvas.clientWidth * .12));
    const strength = Math.max(0, Math.min(1, (distance - 8) / (radius - 8)));
    const gain = strength / Math.max(1, distance);
    callbacks.drive(-dy * gain, dx * gain);
  }

  // While the left thumb drives, the right thumb can tap to jump or rest
  // to crouch. Moving it first reserves that gesture for looking around.
  function endAction() {
    if (crouchTimer !== null) view.clearTimeout(crouchTimer);
    if (actionContact?.crouched) callbacks.crouch(false);
    actionContact = null;
    crouchTimer = null;
  }

  // Touch devices dispatch each fingertip independently. Read both once per frame so a
  // parallel drag does not produce a pinch followed by an equal, opposite pinch.
  function flushPair() {
    cancelFrame();
    if (!syncMode()) return;
    const next = touchPair();
    if (pairBeforeMove && next) {
      const dx = next.x - pairBeforeMove.x;
      const dy = next.y - pairBeforeMove.y;
      if (dx || dy) callbacks.pan(dx, dy);
      if (next.gap > 1 && pairBeforeMove.gap > 1) {
        const delta = -440 * Math.log(next.gap / pairBeforeMove.gap);
        if (Math.abs(delta) > .001) callbacks.dolly(delta);
      }
    }
    pairBeforeMove = next;
  }

  function down(event) {
    if (event.pointerType === 'mouse' && locked()) return;
    const free = syncMode();
    if (event.pointerType !== 'touch' && event.button !== 0 && event.button !== 2) return;
    if (active.has(event.pointerId)) return;
    if (free) flushPair();
    const time = now();
    const held = active.values().next().value;
    if (free && event.pointerType === 'touch') armDrive(held, time);
    const bounds = canvas.getBoundingClientRect();
    const contact = {
      id: event.pointerId, type: event.pointerType, button: event.button,
      x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY,
      time, canTap: active.size === 0, captured: false, clickMoved: false,
      driveEligible: free && event.pointerType === 'touch' &&
        event.clientX < bounds.left + bounds.width * .5,
    };
    flightTap = free && callbacks.toggleFlight && active.size === 1 && held.canTap &&
      held.type === 'touch' && contact.type === 'touch' && time - held.time <= 150
      ? { start: held.time } : null;
    if (active.size) {
      previousTap = null;
      for (const held of active.values()) held.canTap = false;
    }
    if (contact.type === 'mouse') lastMouseDown = contact.time;
    active.set(contact.id, contact);
    if (driveContact && contact.type === 'touch' && active.size === 2 &&
        contact.x >= bounds.left + bounds.width / 2 && callbacks.jump && callbacks.crouch) {
      actionContact = contact;
      crouchTimer = view.setTimeout(() => {
        contact.crouched = true;
        callbacks.crouch(true);
      }, 260);
    }
    pairBeforeMove = touchPair();
    if (!free) return;
    consume(event);
    // events created by assistive tools can be dispatched without an active device
    if (canvas.isConnected && canvas.setPointerCapture) {
      try {
        canvas.setPointerCapture(contact.id);
        contact.captured = true;
      } catch (error) {
        if (error.name !== 'NotFoundError' && error.name !== 'InvalidStateError') throw error;
      }
    }
  }

  function setPoint(contact, event) {
    contact.x = event.clientX;
    contact.y = event.clientY;
    const distance = Math.hypot(contact.x - contact.startX, contact.y - contact.startY);
    if (distance > 3) contact.clickMoved = true;
    if (distance > 9) {
      if (contact === actionContact && !contact.crouched) endAction();
      contact.canTap = false;
      previousTap = null;
      flightTap = null;
    }
  }

  function move(event) {
    if (event.pointerType === 'mouse' && locked()) return;
    const free = syncMode();
    const contact = active.get(event.pointerId);
    if (!contact) return;
    const dx = event.clientX - contact.x;
    const dy = event.clientY - contact.y;
    if (free && !driveContact) armDrive(contact, now());
    setPoint(contact, event);
    if (!free) return;
    consume(event);
    if (driveContact) {
      if (contact === driveContact) driveFrom(contact);
      else if (active.size === 2 && contact.type === 'touch') callbacks.look(dx, dy);
    } else if (active.size === 1 && (dx || dy)) {
      if (contact.button === 2) callbacks.pan(dx, dy);
      else {
        callbacks.look(dx, dy);
        if (contact.type === 'mouse' && contact.clickMoved && callbacks.edgeTurn) {
          const bounds = canvas.getBoundingClientRect();
          const band = Math.min(40, bounds.width * .08);
          const edge = Math.max(0, 1 - Math.min(contact.x - bounds.left, bounds.right - contact.x) / band);
          callbacks.edgeTurn(Math.sign(contact.x - bounds.left - bounds.width / 2) * Math.min(1, edge));
        }
      }
    } else if (pairBeforeMove && pairFrame === null) {
      pairFrame = view.requestAnimationFrame(flushPair);
    }
  }

  function finish(event, cancelled = false) {
    if (event.pointerType === 'mouse' && locked()) return;
    const free = syncMode();
    const contact = active.get(event.pointerId);
    if (!contact) return;
    if (!cancelled) setPoint(contact, event);
    if (free) flushPair();
    active.delete(contact.id);
    if (actionContact && (contact === driveContact || contact === actionContact)) {
      const jump = contact === actionContact && !cancelled && !contact.crouched;
      endAction();
      if (jump) callbacks.jump();
    }
    if (contact.type === 'mouse' && contact.button === 0) callbacks.edgeTurn?.(0);
    if (driveContact === contact) {
      callbacks.drive(0, 0);
      driveContact = null;
    }
    pairBeforeMove = touchPair();
    release(contact);
    if (free) consume(event);
    const time = now();
    if (cancelled) {
      previousTap = null;
      flightTap = null;
      return;
    }
    if (contact.type === 'mouse' && contact.button === 0) {
      mouseClicks = [...mouseClicks.slice(-1), { time, tap: contact.canTap }];
      if (free && event.isTrusted && contact.canTap && !contact.clickMoved && !event.sourceCapabilities?.firesTouchEvents) {
        callbacks.captureLook?.();
      }
    }
    if (contact.type !== 'touch') return;
    lastTouch = { x: contact.x, y: contact.y, time };
    if (flightTap && active.size === 0) {
      const elapsed = time - flightTap.start;
      flightTap = null;
      if (elapsed <= 320) callbacks.toggleFlight();
    }
    if (!contact.canTap || time - contact.time > 320) {
      previousTap = null;
      return;
    }
    if (previousTap && time - previousTap.time <= 350 &&
        Math.hypot(contact.x - previousTap.x, contact.y - previousTap.y) <= 30) {
      previousTap = null;
      changeView(contact.x, contact.y);
    } else {
      previousTap = lastTouch;
    }
  }

  function doubleClick(event) {
    syncMode();
    if (locked()) return;
    const recentTouch = lastTouch && now() - lastTouch.time < 1000 &&
      lastMouseDown < lastTouch.time &&
      Math.hypot(event.clientX - lastTouch.x, event.clientY - lastTouch.y) < 40;
    if (event.sourceCapabilities?.firesTouchEvents || event.pointerType === 'touch' || recentTouch) {
      consume(event);
      return;
    }
    if (event.button !== 0 || mouseClicks.some(click => !click.tap && now() - click.time < 650)) return;
    consume(event);
    // Repeated attempts to capture the mouse should leave the walker in place.
    if (roaming) return;
    callbacks.activateAt(event.clientX, event.clientY);
    if (syncMode() && event.isTrusted) callbacks.captureLook?.();
  }

  function wheel(event) {
    if (!syncMode()) return;
    consume(event);
    let unit = 1;
    if (event.deltaMode === 1) {
      unit = parseFloat(view.getComputedStyle(canvas).lineHeight) || 16;
    } else if (event.deltaMode === 2) {
      unit = canvas.clientHeight || view.innerHeight || 800;
    }
    if (event.deltaY) callbacks.dolly(event.deltaY * unit);
  }

  function bind(target, type, handler) {
    target.addEventListener(type, handler, { capture: true, passive: false, signal: listeners.signal });
  }
  bind(canvas, 'pointerdown', down);
  bind(canvas, 'pointermove', move);
  bind(canvas, 'pointerup', event => finish(event));
  bind(canvas, 'pointercancel', event => finish(event, true));
  bind(canvas, 'lostpointercapture', event => finish(event, true));
  bind(canvas, 'dblclick', doubleClick);
  bind(canvas, 'wheel', wheel);
  bind(canvas, 'contextmenu', event => { if (syncMode()) consume(event); });
  bind(canvas.ownerDocument, 'pointerlockchange', () => { if (locked()) clear(); });
  bind(view, 'blur', clear);
  bind(canvas.ownerDocument, 'visibilitychange', () => { if (canvas.ownerDocument.hidden) clear(); });
  // Also discard an overview press released outside the canvas if no other controller captured it.
  bind(view, 'pointerup', event => { if (event.target !== canvas) finish(event, true); });
  bind(view, 'pointercancel', event => { if (event.target !== canvas) finish(event, true); });

  return function dispose() {
    listeners.abort();
    clear();
  };
}
