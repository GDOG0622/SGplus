const ROW_SELECTOR = 'li.sgp-row, li.sgp-group';
const HANDLE_SELECTOR = '[data-sgp-row-handle], [data-sgp-drag-block]';
const CONTROL_SELECTOR = 'button, a, input, select, textarea, .menu_button, .prompt_manager_prompt_controls, [contenteditable]';
let dispose = null;

export function cancelPromptDrag() {
    dispose?.();
    dispose = null;
}

export function bindPromptDrag(list, { canDrag, getScrollContainer, onDrop, wholeRow }) {
    cancelPromptDrag();
    const controller = new AbortController();
    const listenerOptions = { signal: controller.signal };
    const capture = { ...listenerOptions, capture: true, passive: false };
    let source = null;
    let target = null;
    let after = false;
    let contact = null;
    let pending = 0;
    let ghost = null;
    let frame = 0;
    let moved = false;

    function findRow(element) {
        const row = element?.closest?.(ROW_SELECTOR);
        return row?.parentElement === list ? row : null;
    }

    function clearTarget() {
        target?.classList.remove('sgp-insert-before', 'sgp-insert-after', 'sgp-insert-into');
        target = null;
    }

    function trackTarget(element, y) {
        clearTarget();
        const hit = findRow(element);
        if (!hit || hit === source || hit.classList.contains('sgp-group-member-collapsed')) return;
        if (source.matches('.sgp-group') && source.dataset.sgpBlock === hit.dataset.sgpBlock) return;
        target = hit;
        const bounds = target.getBoundingClientRect();
        after = y > bounds.top + bounds.height / 2;
        // On a phone the finger often covers the first half of the next row.
        // For adjacent siblings, dropping on that half would just reinsert
        // the entry in its old position. Show and use the actual swap instead.
        if (contact?.mobile && source.matches('.sgp-row') && target.matches('.sgp-row')
            && source.dataset.sgpGroupMember === target.dataset.sgpGroupMember
            && Math.abs(y - contact.startY) >= 10) {
            if (source.nextElementSibling === target) after = true;
            if (source.previousElementSibling === target) after = false;
        }
        const into = target.matches('.sgp-group') && source.matches('.sgp-row');
        target.classList.add(into ? 'sgp-insert-into' : after ? 'sgp-insert-after' : 'sgp-insert-before');
    }

    function reset() {
        clearTimeout(pending);
        cancelAnimationFrame(frame);
        pending = 0;
        frame = 0;
        const pointer = contact?.pointerId;
        contact = null;
        if (pointer != null && list.hasPointerCapture?.(pointer)) list.releasePointerCapture(pointer);
        ghost?.remove();
        ghost = null;
        source?.classList.remove('sgp-dragging');
        source = null;
        clearTarget();
    }

    function finish(apply) {
        const from = source;
        const to = target;
        const dropAfter = after;
        reset();
        if (apply && from && to && list.isConnected && from.parentElement === list && to.parentElement === list && canDrag()) {
            onDrop(from, to, dropAfter);
        }
    }

    list.addEventListener('dragstart', event => {
        if (contact) {
            event.preventDefault();
            return;
        }
        if (!canDrag() || event.target?.closest?.(CONTROL_SELECTOR)) return;
        const row = findRow(event.target);
        if (!row || (row.matches('.sgp-group') && !event.target.closest(HANDLE_SELECTOR))) return;
        source = row;
        source.classList.add('sgp-dragging');
        event.dataTransfer?.setData('text/plain', row.dataset.sgpBlock ?? '');
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    }, listenerOptions);
    list.addEventListener('dragover', event => {
        if (!source || contact) return;
        event.preventDefault();
        trackTarget(event.target, event.clientY);
    }, listenerOptions);
    list.addEventListener('dragleave', event => {
        if (source && !list.contains(event.relatedTarget)) clearTarget();
    }, listenerOptions);
    list.addEventListener('drop', event => {
        if (!source || contact) return;
        event.preventDefault();
        trackTarget(event.target, event.clientY);
        finish(true);
    }, listenerOptions);
    list.addEventListener('dragend', () => { if (!contact) reset(); }, listenerOptions);

    function updateContactTarget() {
        ghost.style.transform = `translateY(${contact.y - contact.startY}px)`;
        trackTarget(document.elementFromPoint(contact.x, contact.y), contact.y);
    }

    function autoScroll() {
        if (!contact || !ghost) return;
        if (!list.isConnected || source?.parentElement !== list) return reset();
        const scroller = getScrollContainer();
        if (scroller) {
            const bounds = scroller.getBoundingClientRect();
            const margin = 44;
            const distance = contact.y < bounds.top + margin ? contact.y - bounds.top - margin
                : contact.y > bounds.bottom - margin ? contact.y - bounds.bottom + margin : 0;
            if (distance) {
                scroller.scrollTop += Math.max(-16, Math.min(16, distance * 0.28));
                updateContactTarget();
            }
        }
        frame = requestAnimationFrame(autoScroll);
    }

    function startContactDrag(row) {
        pending = 0;
        if (!contact || !canDrag() || !row.isConnected) return reset();
        source = row;
        source.classList.add('sgp-dragging');
        const bounds = row.getBoundingClientRect();
        ghost = document.createElement('div');
        ghost.className = 'sgp-touch-drag-ghost';
        ghost.textContent = row.querySelector('.completion_prompt_manager_prompt_name, .pgm-group-name')?.textContent?.trim() ?? '';
        ghost.setAttribute('aria-hidden', 'true');
        ghost.style.left = `${bounds.left}px`;
        ghost.style.top = `${bounds.top}px`;
        ghost.style.width = `${bounds.width}px`;
        document.body.append(ghost);
        moved = true;
        updateContactTarget();
        frame = requestAnimationFrame(autoScroll);
    }

    function trackContact(point) {
        contact.x = point.clientX;
        contact.y = point.clientY;
        if (source) return updateContactTarget();
        const distance = Math.hypot(contact.x - contact.startX, contact.y - contact.startY);
        if (contact.handle) {
            if (distance >= 4) startContactDrag(contact.row);
        } else if (distance > 9) {
            // Moving before a whole-row long press is ordinary scrolling.
            reset();
        }
    }

    // Do not infer the actual device from the primary pointer media query.
    // A touchscreen laptop can use mouse, pen and touch on the very same list.
    list.addEventListener('pointerdown', event => {
        if (contact || source || event.button !== 0 || event.isPrimary === false) return;
        moved = false;
        const handle = event.target.closest?.(HANDLE_SELECTOR);
        const row = findRow(handle);
        if (!row || !canDrag()) return;
        event.preventDefault();
        const { pointerId, clientX: x, clientY: y } = event;
        const mobile = event.pointerType === 'touch';
        contact = { pointerId, row, mobile, handle: true, x, y, startX: x, startY: y };
        // Touch browsers already capture the finger on the original element.
        if (mobile && row.matches('.sgp-row')) return;
        // Document listeners also work when a WebView has no pointer capture.
        try { list.setPointerCapture?.(pointerId); } catch { /* already released */ }
    }, capture);
    document.addEventListener('pointermove', event => {
        if (contact?.pointerId == null || event.pointerId !== contact.pointerId) return;
        if (!canDrag() || (event.pointerType === 'mouse' && !event.buttons)) return reset();
        event.preventDefault();
        trackContact(event);
    }, capture);
    document.addEventListener('pointerup', event => {
        if (contact?.pointerId == null || event.pointerId !== contact.pointerId) return;
        if (source) {
            event.preventDefault();
            trackContact(event);
        }
        finish(true);
    }, capture);
    const cancelPointer = event => {
        if (contact?.pointerId != null && event.pointerId === contact.pointerId) reset();
    };
    document.addEventListener('pointercancel', cancelPointer, capture);
    list.addEventListener('lostpointercapture', cancelPointer, listenerOptions);
    window.addEventListener('blur', reset, listenerOptions);

    list.addEventListener('touchstart', event => {
        if (event.touches.length !== 1) return reset();
        if (source || !canDrag()) return;
        const row = findRow(event.target);
        if (!row) return;
        const handle = event.target.closest(HANDLE_SELECTOR);
        // Phones fire pointerdown before touchstart. Once the finger is known,
        // track its identifier, ignoring pointercancel and duplicate pointerup.
        if (contact && !(contact.mobile && contact.pointerId != null && contact.row === row
            && handle && row.matches('.sgp-row'))) return;
        if (!handle) {
            if (!wholeRow || !row.matches('.sgp-row')) return;
            const control = event.target.closest(CONTROL_SELECTOR);
            if (control && !control.matches('.prompt-manager-inspect-action')) return;
        }
        moved = false;
        const { identifier: id, clientX: x, clientY: y } = event.touches[0];
        contact = { id, row, mobile: true, handle: !!handle, x, y, startX: x, startY: y };
        if (handle) {
            if (event.cancelable) event.preventDefault();
            event.stopPropagation();
        } else pending = window.setTimeout(() => startContactDrag(row), 420);
    }, capture);

    document.addEventListener('touchmove', event => {
        if (!contact || contact.pointerId != null) return;
        const point = Array.from(event.touches).find(item => item.identifier === contact.id);
        if (!point || event.touches.length !== 1 || !canDrag()) return reset();
        if (source || contact.handle) {
            if (event.cancelable) event.preventDefault();
            event.stopPropagation();
        }
        trackContact(point);
    }, capture);
    document.addEventListener('touchend', event => {
        if (!contact || contact.pointerId != null) return;
        const point = Array.from(event.changedTouches).find(item => item.identifier === contact.id);
        if (!point) return;
        if (source) {
            if (event.cancelable) event.preventDefault();
            event.stopPropagation();
            trackContact(point);
        }
        finish(true);
    }, capture);
    document.addEventListener('touchcancel', () => { if (contact && contact.pointerId == null) reset(); }, capture);
    list.addEventListener('contextmenu', event => {
        if (contact || moved) event.preventDefault();
    }, listenerOptions);
    list.addEventListener('click', event => {
        if (!moved) return;
        moved = false;
        event.preventDefault();
        event.stopImmediatePropagation();
    }, { ...listenerOptions, capture: true });

    dispose = () => {
        controller.abort();
        reset();
    };
}
