/**
 * record-detail-expenses-display.test.tsx
 *
 * Regression tests for Issue #42:
 * "Section 8 Education & Expenses fields show Rs0 / dash and attachments are
 * missing in View/Edit modes for submitted records."
 */

import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ExpensesAndApprovalGrid } from '@/components/education/ExpensesAndApprovalGrid';

vi.mock('@/components/ui/PhotoUpload', () => ({
  PhotoUpload: ({ id, label }: { id: string; label: string }) => (
    React.createElement('div', { 'data-testid': `photo-upload-${id}`, 'aria-label': label })
  ),
}));

const noop = () => {};

const baseExpenses = {
  schoolFees: 1500,
  tuitionFees: 600,
  books: 400,
  stationery: 200,
  uniform: 800,
  transport: 300,
  otherExpenses: 0,
};

const baseSupport = {
  requiredSchoolFees: 1500,
  requiredBooks: 400,
  requiredStationery: 200,
  requiredUniform: 800,
  requiredTransport: 300,
  requiredOtherSupport: 0,
};

describe('Issue #42 - ExpensesAndApprovalGrid read-only attachment display', () => {
  it('shows inline same-window preview and modal for Fee Receipt when feeReceiptPhotoUrl is populated', () => {
    const { container } = render(
      React.createElement(ExpensesAndApprovalGrid, {
        isReadOnly: true,
        currentExpenses: { ...baseExpenses, feeReceiptPhotoUrl: '/api/submissions/sub-1/asset?docType=feeReceiptPhoto', marksheetPhotoUrl: undefined },
        requiredSupport: baseSupport,
        onCurrentExpenseChange: noop,
        onRequiredSupportChange: noop,
      })
    );
    expect(container.querySelector('a[target="_blank"]')).toBeNull();
    const viewBtn = screen.getByRole('button', { name: /view school fee receipt document/i });
    expect(viewBtn).toBeDefined();

    fireEvent.click(viewBtn);
    expect(screen.getByRole('dialog', { name: /school fee receipt/i })).toBeDefined();
    expect(screen.getByRole('button', { name: /download document/i })).toBeDefined();
  });

  it('shows inline same-window preview for Marksheet when marksheetPhotoUrl is populated', () => {
    const { container } = render(
      React.createElement(ExpensesAndApprovalGrid, {
        isReadOnly: true,
        currentExpenses: { ...baseExpenses, feeReceiptPhotoUrl: undefined, marksheetPhotoUrl: '/api/submissions/sub-1/asset?docType=marksheetPhoto' },
        requiredSupport: baseSupport,
        onCurrentExpenseChange: noop,
        onRequiredSupportChange: noop,
      })
    );
    expect(container.querySelector('a[target="_blank"]')).toBeNull();
    const viewBtn = screen.getByRole('button', { name: /view previous year marksheet document/i });
    expect(viewBtn).toBeDefined();
  });

  it('shows "Not uploaded" for missing document when one document is uploaded', () => {
    render(
      React.createElement(ExpensesAndApprovalGrid, {
        isReadOnly: true,
        currentExpenses: { ...baseExpenses, feeReceiptPhotoUrl: '/api/submissions/sub-1/asset?docType=feeReceiptPhoto', marksheetPhotoUrl: undefined },
        requiredSupport: baseSupport,
        onCurrentExpenseChange: noop,
        onRequiredSupportChange: noop,
      })
    );
    const notUploaded = screen.getByText('Not uploaded');
    expect(notUploaded).toBeDefined();
    expect(screen.getByRole('button', { name: /view school fee receipt document/i })).toBeDefined();
  });

  it('does not render document section when neither documents nor remarks exist in read-only mode', () => {
    render(
      React.createElement(ExpensesAndApprovalGrid, {
        isReadOnly: true,
        currentExpenses: { ...baseExpenses, feeReceiptPhotoUrl: undefined, marksheetPhotoUrl: undefined, remarks: '' },
        requiredSupport: baseSupport,
        onCurrentExpenseChange: noop,
        onRequiredSupportChange: noop,
      })
    );
    expect(screen.queryByText('Document Verification Proofs')).toBeNull();
  });

  it('renders remarks text in read-only mode', () => {
    render(
      React.createElement(ExpensesAndApprovalGrid, {
        isReadOnly: true,
        currentExpenses: { ...baseExpenses, remarks: 'Marksheet pending from school office' },
        requiredSupport: baseSupport,
        onCurrentExpenseChange: noop,
        onRequiredSupportChange: noop,
      })
    );
    expect(screen.getByText('Marksheet pending from school office')).toBeDefined();
  });

  it('does NOT render remarks section when remarks is undefined', () => {
    render(
      React.createElement(ExpensesAndApprovalGrid, {
        isReadOnly: true,
        currentExpenses: { ...baseExpenses, remarks: undefined },
        requiredSupport: baseSupport,
        onCurrentExpenseChange: noop,
        onRequiredSupportChange: noop,
      })
    );
    expect(screen.queryByText('Remarks')).toBeNull();
  });
});

describe('Issue #42 - correct expense value display', () => {
  it('does NOT show fabricated non-zero fallback amounts for zero-fee records', () => {
    render(
      React.createElement(ExpensesAndApprovalGrid, {
        isReadOnly: true,
        currentExpenses: { schoolFees: 0, tuitionFees: 0, books: 0, stationery: 0, uniform: 0, transport: 0, otherExpenses: 0 },
        requiredSupport: baseSupport,
        onCurrentExpenseChange: noop,
        onRequiredSupportChange: noop,
      })
    );
    expect(screen.queryByText('1,200')).toBeNull();
    expect(screen.queryByText('600')).toBeNull();
    expect(screen.queryByText('800')).toBeNull();
  });
});

describe('Issue #42 - PhotoUpload write-only constraint', () => {
  it('does NOT render PhotoUpload inputs in read-only mode', () => {
    render(
      React.createElement(ExpensesAndApprovalGrid, {
        isReadOnly: true,
        currentExpenses: baseExpenses,
        requiredSupport: baseSupport,
        onCurrentExpenseChange: noop,
        onRequiredSupportChange: noop,
      })
    );
    expect(screen.queryByTestId('photo-upload-expenses-feeReceiptPhotoUrl')).toBeNull();
    expect(screen.queryByTestId('photo-upload-expenses-marksheetPhotoUrl')).toBeNull();
  });

  it('DOES render PhotoUpload inputs in write (edit) mode', () => {
    render(
      React.createElement(ExpensesAndApprovalGrid, {
        isReadOnly: false,
        currentExpenses: baseExpenses,
        requiredSupport: baseSupport,
        onCurrentExpenseChange: noop,
        onRequiredSupportChange: noop,
      })
    );
    expect(screen.getByTestId('photo-upload-expenses-feeReceiptPhotoUrl')).toBeDefined();
    expect(screen.getByTestId('photo-upload-expenses-marksheetPhotoUrl')).toBeDefined();
  });

  it('does NOT render attachment links in write mode', () => {
    render(
      React.createElement(ExpensesAndApprovalGrid, {
        isReadOnly: false,
        currentExpenses: { ...baseExpenses, feeReceiptPhotoUrl: 'https://example.com/receipt.jpg' },
        requiredSupport: baseSupport,
        onCurrentExpenseChange: noop,
        onRequiredSupportChange: noop,
      })
    );
    expect(screen.queryByRole('link', { name: /open school fee receipt document/i })).toBeNull();
  });
});
