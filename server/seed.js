const bcrypt = require('bcryptjs');
const { get, run } = require('./db');

/**
 * Seeds realistic sample sales members and enquiries for quick exploration.
 * Never duplicates existing sample phones.
 */
function seedSampleData(ownerId) {
  const now = Date.now();
  const isoAgo = (minutes) => new Date(now - minutes * 60 * 1000).toISOString();

  const staffDefs = [
    { name: 'Rahul Sharma', phone: '9876543211', pin: '1234' },
    { name: 'Priya Nair', phone: '9876543212', pin: '1234' },
  ];

  const staffIds = [];
  for (const s of staffDefs) {
    let row = get('SELECT id FROM users WHERE phone = ?', [s.phone]);
    if (!row) {
      const hash = bcrypt.hashSync(s.pin, 10);
      const res = run(
        `INSERT INTO users (name, phone, role, password_hash, is_active, created_at)
         VALUES (?, ?, 'sales', ?, 1, ?)`,
        [s.name, s.phone, hash, isoAgo(600)]
      );
      row = { id: res.lastInsertRowid };
    }
    staffIds.push(row.id);
  }

  const existingCount = get('SELECT COUNT(*) AS cnt FROM enquiries').cnt;
  if (existingCount > 0) {
    return { seeded_staff: staffIds.length, seeded_enquiries: 0 };
  }

  const enquiries = [
    {
      customer_name: 'Amit Verma',
      customer_phone: '+919811122233',
      product_name: 'Industrial RO Plant 1000 LPH',
      description: 'Walk-in enquiry at showroom. Needs turnkey installation for food processing unit in Noida.',
      status: 'pending',
      assigned_to: staffIds[0],
      assigned_at: isoAgo(185),
      last_reminder_at: isoAgo(65),
      reminder_count: 1,
      first_called_at: null,
      last_called_at: null,
      call_count: 0,
      completion_notes: null,
      completed_at: null,
      created_at: isoAgo(190),
    },
    {
      customer_name: 'Sneha Kulkarni',
      customer_phone: '+919822233344',
      product_name: 'Commercial Solar Heater 500L',
      description: 'Referred by Mr. Deshmukh. Looking for quote and site visit for a boutique guesthouse.',
      status: 'pending',
      assigned_to: staffIds[1],
      assigned_at: isoAgo(35),
      last_reminder_at: null,
      reminder_count: 0,
      first_called_at: null,
      last_called_at: null,
      call_count: 0,
      completion_notes: null,
      completed_at: null,
      created_at: isoAgo(40),
    },
    {
      customer_name: 'Vikram Patel',
      customer_phone: '+919833344455',
      product_name: 'DG Set 62.5 kVA Silent',
      description: 'Phone call to owner office. Urgent backup power requirement before month-end opening.',
      status: 'contacted',
      assigned_to: staffIds[0],
      assigned_at: isoAgo(240),
      last_reminder_at: null,
      reminder_count: 0,
      first_called_at: isoAgo(210),
      last_called_at: isoAgo(210),
      call_count: 1,
      completion_notes: null,
      completed_at: null,
      created_at: isoAgo(250),
    },
    {
      customer_name: 'Meera Reddy',
      customer_phone: '+919844455566',
      product_name: 'Hydraulic Goods Lift 2T',
      description: 'Trade expo lead. Warehouse renovation in progress, needs drawing & GST quotation.',
      status: 'completed',
      assigned_to: staffIds[1],
      assigned_at: isoAgo(1440),
      last_reminder_at: null,
      reminder_count: 0,
      first_called_at: isoAgo(1410),
      last_called_at: isoAgo(1320),
      call_count: 2,
      completion_notes: 'Quote Sent — Shared ₹4.8L GST quotation on email. Customer confirmed site inspection for Thursday morning.',
      completed_at: isoAgo(1300),
      created_at: isoAgo(1460),
    },
  ];

  for (const e of enquiries) {
    const res = run(
      `INSERT INTO enquiries (
         customer_name, customer_phone, product_name, description, status,
         assigned_to, created_by, assigned_at, last_reminder_at, reminder_count,
         first_called_at, last_called_at, call_count, completion_notes, completed_at,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        e.customer_name,
        e.customer_phone,
        e.product_name,
        e.description,
        e.status,
        e.assigned_to,
        ownerId,
        e.assigned_at,
        e.last_reminder_at,
        e.reminder_count,
        e.first_called_at,
        e.last_called_at,
        e.call_count,
        e.completion_notes,
        e.completed_at,
        e.created_at,
        e.completed_at || e.last_called_at || e.assigned_at || e.created_at,
      ]
    );

    const enquiryId = res.lastInsertRowid;

    if (e.call_count > 0) {
      run(
        `INSERT INTO call_logs (enquiry_id, staff_id, called_at) VALUES (?, ?, ?)`,
        [enquiryId, e.assigned_to, e.first_called_at]
      );
      if (e.call_count > 1) {
        run(
          `INSERT INTO call_logs (enquiry_id, staff_id, called_at) VALUES (?, ?, ?)`,
          [enquiryId, e.assigned_to, e.last_called_at]
        );
      }
    }

    if (e.status === 'pending') {
      run(
        `INSERT INTO notifications (user_id, enquiry_id, type, title, body, is_read, created_at)
         VALUES (?, ?, 'assigned', ?, ?, 0, ?)`,
        [
          e.assigned_to,
          enquiryId,
          'New Enquiry Assigned',
          `${e.customer_name} — ${e.product_name}. Tap Call Now to contact.`,
          e.assigned_at,
        ]
      );
      if (e.reminder_count > 0) {
        run(
          `INSERT INTO notifications (user_id, enquiry_id, type, title, body, is_read, created_at)
           VALUES (?, ?, 'reminder', ?, ?, 0, ?)`,
          [
            e.assigned_to,
            enquiryId,
            `Follow-up Reminder #${e.reminder_count}`,
            `${e.customer_name} (${e.product_name}) is still waiting for your call. Tap to call now.`,
            e.last_reminder_at,
          ]
        );
      }
    }
  }

  // Add sample owner alerts
  run(
    `INSERT INTO notifications (user_id, enquiry_id, type, title, body, is_read, created_at)
     VALUES (?, 3, 'contacted', 'Customer Contacted', 'Rahul Sharma called Vikram Patel (DG Set 62.5 kVA Silent).', 0, ?)`,
    [ownerId, isoAgo(210)]
  );
  run(
    `INSERT INTO notifications (user_id, enquiry_id, type, title, body, is_read, created_at)
     VALUES (?, 4, 'completed', 'Call Completed', 'Priya Nair completed Meera Reddy (Hydraulic Goods Lift 2T): Quote Sent.', 1, ?)`,
    [ownerId, isoAgo(1300)]
  );

  return {
    seeded_staff: staffIds.length,
    seeded_enquiries: enquiries.length,
    demo_logins: staffDefs.map((s) => ({ name: s.name, phone: s.phone, pin: s.pin })),
  };
}

module.exports = { seedSampleData };
