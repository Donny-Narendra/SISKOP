import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import OperatorOpnameOnlyPage from './OperatorOpnameOnlyPage';
import sourceCode from './OperatorOpnameOnlyPage.tsx?raw';

vi.mock('../../components/pos/CameraScannerModal', () => ({
  default: () => null,
}));

vi.mock('../../context/FeedbackContext', () => ({
  useFeedback: () => ({
    showToast: vi.fn(),
  }),
}));

vi.mock('../../contexts/AuthContext', () => ({
  useOptionalAuth: () => ({
    loading: false,
    user: {
      id: 'op-1',
      email: 'op1@siskop.test',
      full_name: 'Operator Satu',
      role: 'operator',
      is_active: true,
      can_access_pos: false,
      can_access_opname: true,
      opname_only: true,
      restrictions: [],
    },
    logout: vi.fn(),
  }),
}));

describe('OperatorOpnameOnlyPage Optimization, Double-Submit Guard & Option B Colors', () => {
  it('renders initial markup with Option B static labels (data-origin-static) and VIRTUAL_COMPUTED counters', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <OperatorOpnameOnlyPage />
      </MemoryRouter>
    );

    expect(html).toContain('data-origin-static="true"');
    expect(html).toContain('Cek Fisik Inventory (Blind Count)');
    expect(html).toContain('data-origin="VIRTUAL_COMPUTED"');
    expect(html).not.toContain('system_stock');
  });

  it('removes redundant getMyOperatorAccess call and lazy-triggers ensureDailyOpnameAssignments only when tasks are empty', () => {
    expect(sourceCode).not.toContain('getMyOperatorAccess');
    expect(sourceCode).not.toContain('mode=current_access');

    // Loads operator tasks first, then only calls ensureDailyOpnameAssignments if list.length === 0
    expect(sourceCode).toContain('hasAutoEnsuredTodayRef');
    expect(sourceCode).toMatch(/list\.length === 0\s*&&\s*options\?\.allowAutoEnsure/);
    expect(sourceCode).toContain('getOperatorDailyTasks(operatorId, todayStr, {');
    expect(sourceCode).toContain('forceRefresh: true');
  });

  it('guards against Enter + onBlur double-submit race condition with inFlightTaskIdsRef and marks saved rows D1_LIVE', () => {
    expect(sourceCode).toContain('inFlightTaskIdsRef');
    expect(sourceCode).toContain('inFlightTaskIdsRef.current.has(task.id)');
    expect(sourceCode).toContain('inFlightTaskIdsRef.current.add(task.id)');
    expect(sourceCode).toContain('inFlightTaskIdsRef.current.delete(task.id)');
    expect(sourceCode).toContain("markDataOrigin(updated, 'D1_LIVE', { deep: false })");
  });

  it('enforces Option B 3-layer color architecture and zero native browser dialogs or book stock leaks', () => {
    // Per-card DataOriginScope
    expect(sourceCode).toContain('<DataOriginScope');
    expect(sourceCode).toContain('source={task}');

    // VIRTUAL_COMPUTED for computed progress/category/filter counts
    const virtualValues = sourceCode.match(/<DataOriginValue[\s\S]*?origin="VIRTUAL_COMPUTED"/g) ?? [];
    expect(virtualValues.length).toBeGreaterThanOrEqual(6);

    // Zero window.alert / window.confirm
    expect(sourceCode).not.toMatch(/window\.(alert|confirm)/);

    // Zero system_stock exposure
    expect(sourceCode).not.toContain('system_stock');
  });
});
