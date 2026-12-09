import { describe, it, expect } from 'vitest';
import {
  buildBeneficiaryLinelistCsv,
  LINELIST_CSV_HEADERS_BASE,
  LINELIST_CSV_HEADERS_WITH_FINANCE,
} from '@/lib/export/linelistCsvExport';
import { parseBeneficiaryRecord, type SupervisorBeneficiaryRow } from '@/lib/read-model/supervisorReadModel';

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      result.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur);
  return result;
}

describe('Beneficiary Linelist Structured CSV Export', () => {
  it('1. prepends UTF-8 BOM, enforces exact column schema order, and omits raw enum leaks or mojibake dashes', () => {
    const rawUnapproved = {
      '1\nUnique ID': 'SUB-EXPORT-01',
      '3\nSubmission Time': '2026-12-09T09:15:00.000Z',
      '42\nART ID Number': 'MH-DHU-081650-01',
      '9\nChild Name': 'Aarav Patil',
      '10\nDate of Birth': '2016-05-12',
      '11\nAge': 10,
      '12\nGender': 'M',
      '13\nOrphan Status': 'Both parents alive',
      '14\nCaregiver Full Name': 'Sunita Patil',
      '15\nCaregiver Relation': 'Mother',
      '18\nState': 'Maharashtra',
      '19\nDistrict': 'Dhule',
      talukMandalBlock: 'Sakri',
      pinCode: '424304',
      '40\nART Status': 'On ART',
      '49\nEducation Status': 'Currently attending school',
      '50\nSchool Name': 'ZP School Sakri',
      '52\nCurrent Class': '5th Std',
      '53\nSchool Type': 'Government school',
      '63\nTotal Annual Education Cost': 6000,
      '67\nApproved Alliance India': 'Pending',
      supportCategories: ['education', 'nutrition'],
      // Leave haemoglobin, BMI, and viral load empty to test zero fake "Normal" defaults!
      '32\nCurrent Weight (kg)': '',
      '33\nCurrent Height (cm)': '',
      '34\nBMI': '',
      '36\nHemoglobin (g/dL)': '',
      '45\nViral Load': '—',
      '25\nPassbook Front Page Link': '',
      '26\nAadhaar Card Link': 'https://storage.googleapis.com/bucket/aadhaar.jpg',
      '27\nPassport Size Photo Link': 'https://storage.googleapis.com/bucket/photo.jpg',
      '6\nSignature /\nThumb Impression': 'https://storage.googleapis.com/bucket/sig.png',
      '64\nSchool Fee Receipt Link': 'https://storage.googleapis.com/bucket/fee.pdf',
      '65\nMarksheet Photo Link': 'https://storage.googleapis.com/bucket/mark.pdf',
      // PII fields inside rawRecord that must never leak
      '24\nChild Aadhaar Number': '499118625243',
      '21\nBank Account Number': '12345678901234',
      '70\nForm Submitted By': 'Farid Sayyed',
    };

    const row: SupervisorBeneficiaryRow = parseBeneficiaryRecord(rawUnapproved);
    const csv = buildBeneficiaryLinelistCsv([row], { includeFinanceSummary: true });

    // Must start with UTF-8 BOM
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const withoutBom = csv.slice(1);

    // Zero raw internal enums or mojibake dashes
    expect(withoutBom).not.toContain('â€“');
    expect(withoutBom).not.toContain('—');
    expect(withoutBom).not.toContain('not_yet_due');
    expect(withoutBom).not.toContain('incomplete');

    // Never leak unmasked Aadhaar or full bank account numbers
    expect(withoutBom).not.toContain('499118625243');
    expect(withoutBom).not.toContain('12345678901234');

    const lines = withoutBom.split('\r\n');
    expect(lines).toHaveLength(2);

    const headers = parseCsvLine(lines[0]);
    expect(headers).toEqual([...LINELIST_CSV_HEADERS_WITH_FINANCE]);

    const cells = parseCsvLine(lines[1]);
    const byHeader = Object.fromEntries(headers.map((h, i) => [h, cells[i]]));

    expect(byHeader['Ref ID']).toBe('MH-DHU-081650-01');
    expect(byHeader['Submission Date (IST)']).toContain('2026-12-09');
    expect(byHeader['Field Worker Name']).toBe('Farid Sayyed');
    expect(byHeader['Support Categories']).toBe('Education; Nutrition');
    expect(byHeader['Gender']).toBe('Male');
    expect(byHeader['Block / Taluka']).toBe('Sakri');
    expect(byHeader['PIN Code']).toBe('424304');

    // Blank Hb/BMI/VL MUST export as empty "", never falsely labeled "Normal"
    expect(byHeader['BMI']).toBe('');
    expect(byHeader['BMI Category']).toBe('');
    expect(byHeader['Viral Load']).toBe('');
    expect(byHeader['VL Status']).toBe('');
    expect(byHeader['Haemoglobin (g/dL)']).toBe('');
    expect(byHeader['Hb Category']).toBe('');

    expect(byHeader['Document Status']).toBe('Docs Pending');
    expect(byHeader['Missing Documents']).toContain('Bank Passbook Front Page');
    expect(byHeader['Approval Status']).toBe('Pending Review');
    expect(byHeader['Bank Workflow Status']).toBe('Not Yet Due');
  });

  it('2. normalizes F/Other genders, approved workflow + finance columns, preserves leading-zero PIN, and neutralizes formula injection', () => {
    const rawApproved = {
      '1\nUnique ID': 'SUB-EXPORT-02',
      '3\nSubmission Time': '2026-12-08T08:00:00.000Z',
      remoteSubmissionId: 'SUB-EXPORT-02',
      '42\nART ID Number': 'DL-SOU-071231-01',
      '9\nChild Name': '=CMD("calc")',
      '10\nDate of Birth': '2017-08-20',
      '11\nAge': 9,
      '12\nGender': 'F',
      '13\nOrphan Status': 'Single orphan',
      '14\nCaregiver Full Name': '+Meena Devi',
      '15\nCaregiver Relation': 'Mother',
      '18\nState': 'Delhi',
      '19\nDistrict': 'South Delhi',
      talukMandalBlock: 'Saket',
      pinCode: '011001',
      '32\nCurrent Weight (kg)': 22,
      '33\nCurrent Height (cm)': 124,
      '34\nBMI': 14.3,
      '36\nHemoglobin (g/dL)': 6.8,
      '40\nART Status': 'On ART',
      '45\nViral Load': '< 50',
      '46b\nCD4 Count': 540,
      '53\nSchool Type': 'Government school',
      '49\nEducation Status': 'Currently going to school',
      '63\nTotal Annual Education Cost': 12000,
      '20\nBank Account Holder Name': 'Meena Devi',
      '21\nBank Account Number': '987654321012',
      '22\nBank IFSC Code': 'SBIN0004120',
      '23\nBank Name': 'State Bank of India',
      bankName: 'State Bank of India',
      branchName: 'Saket Branch',
      '25\nPassbook Front Page Link': 'https://storage.googleapis.com/p.jpg',
      '26\nAadhaar Card Link': 'https://storage.googleapis.com/a.jpg',
      '27\nPassport Size Photo Link': 'https://storage.googleapis.com/c.jpg',
      '6\nSignature /\nThumb Impression': 'https://storage.googleapis.com/s.png',
      '64\nSchool Fee Receipt Link': 'https://storage.googleapis.com/f.pdf',
      '65\nMarksheet Photo Link': 'https://storage.googleapis.com/m.pdf',
      '67\nApproved Alliance India': 'Approved',
      approvedByName: 'Admin Coordinator',
      approvedAt: '2026-12-08T10:30:00.000Z',
      financeSummary: {
        requiredAmount: 12000,
        totalPaid: 6000,
        remainingAmount: 6000,
        financeStatus: 'IN_PROGRESS',
      },
    };

    const row = parseBeneficiaryRecord(rawApproved);
    const csvWithFinance = buildBeneficiaryLinelistCsv([row], { includeFinanceSummary: true });
    const lines = csvWithFinance.slice(1).split('\r\n');
    const headers = parseCsvLine(lines[0]);
    const cells = parseCsvLine(lines[1]);
    const byHeader = Object.fromEntries(headers.map((h, i) => [h, cells[i]]));

    // Formula injection neutralized cleanly
    expect(byHeader['Child Name']).toBe("'=CMD(\"calc\")");
    expect(byHeader['Caregiver Name']).toBe("'+Meena Devi");

    // PIN with leading zero preserved against Excel number coercion
    expect(cells.join(',')).toContain('011001');

    expect(byHeader['Gender']).toBe('Female');
    expect(byHeader['BMI']).toBe('14.3');
    expect(byHeader['BMI Category']).toBe('Moderate Underweight');
    expect(byHeader['Viral Load']).toBe('< 50');
    expect(byHeader['VL Status']).toBe('Undetectable (<50 copies/mL)');
    expect(byHeader['Haemoglobin (g/dL)']).toBe('6.8');
    expect(byHeader['Hb Category']).toBe('Severe Anemia');
    expect(byHeader['CD4 Count']).toBe('540');

    expect(byHeader['Document Status']).toBe('Complete');
    expect(byHeader['Missing Documents']).toBe('');
    expect(byHeader['Approval Status']).toBe('Approved');
    expect(byHeader['Approved By']).toBe('Admin Coordinator');
    expect(byHeader['Approval Date (IST)']).toContain('2026-12-08');
    expect(byHeader['Bank Workflow Status']).toBe('Bank Details Complete');

    expect(byHeader['Sanctioned Amount (INR)']).toBe('12000');
    expect(byHeader['Total Disbursed (INR)']).toBe('6000');
    expect(byHeader['Remaining Balance (INR)']).toBe('6000');
    expect(byHeader['Disbursement Status']).toBe('In Progress');

    // Field worker role omits finance summary columns
    const csvBase = buildBeneficiaryLinelistCsv([row], { includeFinanceSummary: false });
    const baseHeaders = parseCsvLine(csvBase.slice(1).split('\r\n')[0]);
    expect(baseHeaders).toEqual([...LINELIST_CSV_HEADERS_BASE]);
  });
});
