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
    let source = null;
    let target = null;
    let after = false;
    let touch = null;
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
        const into = target.matches('.sgp-group') && source.matches('.sgp-row');
        target.classList.add(into ? 'sgp-insert-into' : after ? 'sgp-insert-after' : 'sgp-insert-before');
    }

    function reset() {
        clearTimeout(pending);
        cancelAnimationFrame(frame);
        pending = 0;
        frame = 0;
        touch = null;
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
        if (apply && from && to && canDrag()) onDrop(from, to, dropAfter);
    }

    list.addEventListener('dragstart', event => {
        if (!canDrag() || event.target?.closest?.(CONTROL_SELECTOR)) return;
        const row = findRow(event.target);
        if (!row || (row.matches('.sgp-group') && !event.target.closest(HANDLE_SELECTOR))) return;
        source = row;
        source.classList.add('sgp-dragging');
        event.dataTransfer?.setData('text/plain', row.dataset.sgpBlock ?? '');
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
    }, listenerOptions);
    list.addEventListener('dragover', event => {
        if (!source || touch) return;
        event.preventDefault();
        trackTarget(event.target, event.clientY);
    }, listenerOptions);
    list.addEventListener('dragleave', event => {
        if (source && !list.contains(event.relatedTarget)) clearTarget();
    }, listenerOptions);
    list.addEventListener('drop', event => {
        if (!source || touch) return;
        event.preventDefault();
        trackTarget(event.target, event.clientY);
        finish(true);
    }, listenerOptions);
    list.addEventListener('dragend', reset, listenerOptions);

    function updateTouchTarget() {
        ghost.style.transform = `translateY(${touch.y - touch.startY}px)`;
        trackTarget(document.elementFromPoint(touch.x, touch.y), touch.y);
    }

    function autoScroll() {
        if (!touch || !ghost) return;
        const scroller = getScrollContainer();
        if (scroller) {
            const bounds = scroller.getBoundingClientRect();
            const margin = 44;
            const distance = touch.y < bounds.top + margin ? touch.y - bounds.top - margin
                : touch.y > bounds.bottom - margin ? touch.y - bounds.bottom + margin : 0;
            if (distance) {
                scroller.scrollTop += Math.max(-16, Math.min(16, distance * 0.28));
                updateTouchTarget();
            }
        }
        frame = requestAnimationFrame(autoScroll);
    }

    function startTouchDrag(row) {
        pending = 0;
        if (!touch || !canDrag() || !row.isConnected) return;
        source = row;
        source.classList.add('sgp-dragging');
        const bounds = row.getBoundingClientRect();
        ghost = row.cloneNode(true);
        ghost.className = 'sgp-touch-drag-ghost';
        ghost.textContent = row.querySelector('.completion_prompt_manager_prompt_name, .pgm-group-name')?.textContent?.trim() ?? '';
        ghost.setAttribute('aria-hidden', 'true');
        ghost.style.left = `${bounds.left}px`;
        ghost.style.top = `${bounds.top}px`;
        ghost.style.width = `${bounds.width}px`;
        document.body.append(ghost);
        moved = true;
        updateTouchTarget();
        frame = requestAnimationFrame(autoScroll);
    }

    list.addEventListener('touchstart', event => {
        moved = false;
        if (event.touches.length !== 1 || !canDrag()) {
            reset();
            return;
        }
        const row = findRow(event.target);
        const handle = event.target.closest(HANDLE_SELECTOR);
        if (!row || (!handle && (!wholeRow || row.matches('.sgp-group') || event.target.closest(CONTROL_SELECTOR)))) return;
        const point = event.touches[0];
        touch = { id: point.identifier, x: point.clientX, y: point.clientY, startX: point.clientX, startY: point.clientY };
        pending = window.setTimeout(() => startTouchDrag(row), 420);
    }, { ...listenerOptions, passive: true });

    document.addEventListener('touchmove', event => {
        if (!touch) return;
        const point = [...event.touches].find(item => item.identifier === touch.id);
        if (!point || event.touches.length !== 1 || !canDrag()) {
            reset();
            return;
        }
        touch.x = point.clientX;
        touch.y = point.clientY;
        if (!source) {
            if (Math.hypot(touch.x - touch.startX, touch.y - touch.startY) > 9) reset();
            return;
        }
        if (event.cancelable) event.preventDefault();
        updateTouchTarget();
    }, { ...listenerOptions, passive: false });
    document.addEventListener('touchend', event => {
        if (!touch || ![...event.changedTouches].some(item => item.identifier === touch.id)) return;
        if (source && event.cancelable) event.preventDefault();
        finish(true);
    }, { ...listenerOptions, passive: false });
    document.addEventListener('touchcancel', reset, listenerOptions);
    list.addEventListener('contextmenu', event => {
        if (touch || moved) event.preventDefault();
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
