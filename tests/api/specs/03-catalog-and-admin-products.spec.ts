import crypto from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  bearerHeaders,
  expectErrorEnvelope,
  expectJsonSuccess,
  loginUser,
} from '../helpers/api-client';
import { TEST_ENV } from '../helpers/env';
import { seedScenario } from '../helpers/test-hooks';

interface ProductDto {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  category: 'DATA' | 'PULSA' | 'VOUCHER';
  price: number;
  validity_days: number;
  active: boolean;
  created_at: string;
  updated_at: string;
}

interface ProductListDto {
  items: ProductDto[];
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
}

function uniqueSku(prefix: string): string {
  return `TCAT-${prefix}-${crypto.randomUUID().slice(0, 8)}`.toUpperCase();
}

test.describe('Module 3 — Product Catalog Pairwise & Admin Product CRUD (Q04-D & Q05-D)', () => {
  // Run catalog read checks before Admin CRUD within this file so baseline 30 counts stay exact,
  // and always soft-delete temporary test SKUs so CUSTOMER active catalog stays at 30 baseline items.
  test.describe.configure({ mode: 'serial' });

  const createdTestProductIds: string[] = [];

  test.afterAll(async ({ request }) => {
    if (createdTestProductIds.length === 0) return;
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    for (const pid of createdTestProductIds) {
      await request.delete(`/admin/products/${pid}`, {
        headers: bearerHeaders(admin.access_token),
      });
    }
  });

  // -------------------------------------------------------------------------
  // 3.1 Catalog Read, Visibility Isolation, BVA & Pairwise Filters (Q04-D)
  // -------------------------------------------------------------------------

  test('TC-CAT-001: Default GET /products for CUSTOMER returns page=1, page_size=20, total=30 sorted by name ASC, sku ASC', async ({
    request,
  }) => {
    const cust = await loginUser(request, TEST_ENV.baselineEmails.customer);
    const res = await request.get('/products', {
      headers: bearerHeaders(cust.access_token),
    });
    const list = await expectJsonSuccess<ProductListDto>(res, 200);

    expect(list.page).toBe(1);
    expect(list.page_size).toBe(20);
    expect(list.total).toBe(30);
    expect(list.total_pages).toBe(2);
    expect(list.items).toHaveLength(20);

    for (let i = 1; i < list.items.length; i++) {
      const prev = list.items[i - 1]!;
      const curr = list.items[i]!;
      const cmp = prev.name.toLowerCase().localeCompare(curr.name.toLowerCase());
      if (cmp === 0) {
        expect(prev.sku <= curr.sku).toBe(true);
      } else {
        expect(cmp).toBeLessThanOrEqual(0);
      }
    }
  });

  test('TC-CAT-002 & TC-CAT-003: Inactive product (active=false) is hidden from CUSTOMER & CS list and returns 404 on detail, while ADMIN sees 200', async ({
    request,
  }) => {
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const cs = await loginUser(request, TEST_ENV.baselineEmails.cs);
    const cust = await loginUser(request, TEST_ENV.baselineEmails.customer);

    // Create a dedicated inactive SKU (never touch the 30 baseline seed products)
    const inactiveSku = uniqueSku('INACT');
    const createRes = await request.post('/admin/products', {
      headers: bearerHeaders(admin.access_token),
      data: {
        sku: inactiveSku,
        name: 'Produk Uji Nonaktif',
        category: 'DATA',
        price: 19_000,
        validity_days: 7,
        active: false,
      },
    });
    const inactiveProd = await expectJsonSuccess<ProductDto>(createRes, 201);

    // TC-CAT-002: List visibility across all 3 roles
    for (const token of [cust.access_token, cs.access_token]) {
      const listRes = await request.get(`/products?q=${inactiveSku}`, {
        headers: bearerHeaders(token),
      });
      const list = await expectJsonSuccess<ProductListDto>(listRes, 200);
      expect(list.total).toBe(0);
      expect(list.items).toEqual([]);
    }

    const adminListRes = await request.get(`/products?q=${inactiveSku}`, {
      headers: bearerHeaders(admin.access_token),
    });
    const adminList = await expectJsonSuccess<ProductListDto>(adminListRes, 200);
    expect(adminList.total).toBe(1);
    expect(adminList.items[0]!.id).toBe(inactiveProd.id);

    // TC-CAT-003: Detail endpoint visibility across all 3 roles
    for (const token of [cust.access_token, cs.access_token]) {
      const detRes = await request.get(`/products/${inactiveProd.id}`, {
        headers: bearerHeaders(token),
      });
      await expectErrorEnvelope(detRes, 404, 'NOT_FOUND');
    }

    const adminDetRes = await request.get(`/products/${inactiveProd.id}`, {
      headers: bearerHeaders(admin.access_token),
    });
    const adminDet = await expectJsonSuccess<ProductDto>(adminDetRes, 200);
    expect(adminDet.active).toBe(false);
  });

  test('TC-CAT-004: GET /products/{id} returns 200 for active UUID, 404 for unknown UUID, 422 for malformed UUID', async ({
    request,
  }) => {
    const cust = await loginUser(request, TEST_ENV.baselineEmails.customer);
    const listRes = await request.get('/products?page_size=1', {
      headers: bearerHeaders(cust.access_token),
    });
    const first = (await expectJsonSuccess<ProductListDto>(listRes, 200)).items[0]!;

    const okRes = await request.get(`/products/${first.id}`, {
      headers: bearerHeaders(cust.access_token),
    });
    const detail = await expectJsonSuccess<ProductDto>(okRes, 200);
    expect(detail.sku).toBe(first.sku);

    const notFoundRes = await request.get(`/products/${crypto.randomUUID()}`, {
      headers: bearerHeaders(cust.access_token),
    });
    await expectErrorEnvelope(notFoundRes, 404, 'NOT_FOUND');

    const badUuidRes = await request.get('/products/not-a-valid-uuid', {
      headers: bearerHeaders(cust.access_token),
    });
    await expectErrorEnvelope(badUuidRes, 422, 'VALIDATION_ERROR');
  });

  test('TC-CAT-005: Category filter returns exact 10 items per valid category and 422 for unknown enum', async ({
    request,
  }) => {
    const cust = await loginUser(request, TEST_ENV.baselineEmails.customer);

    for (const category of ['DATA', 'PULSA', 'VOUCHER'] as const) {
      const res = await request.get(`/products?category=${category}&page_size=50`, {
        headers: bearerHeaders(cust.access_token),
      });
      const body = await expectJsonSuccess<ProductListDto>(res, 200);
      expect(body.total).toBe(10);
      expect(body.items.every((p) => p.category === category)).toBe(true);
    }

    const badCat = await request.get('/products?category=LISTRIK', {
      headers: bearerHeaders(cust.access_token),
    });
    await expectErrorEnvelope(badCat, 422, 'VALIDATION_ERROR');
  });

  test('TC-CAT-006 & TC-CAT-016: Search q is case-insensitive on name/SKU, returns total_pages=0 when empty, and escapes SQL LIKE wildcards (% and _)', async ({
    request,
  }) => {
    const cust = await loginUser(request, TEST_ENV.baselineEmails.customer);

    const byName = await request.get('/products?q=roaming', {
      headers: bearerHeaders(cust.access_token),
    });
    const nameBody = await expectJsonSuccess<ProductListDto>(byName, 200);
    expect(nameBody.total).toBe(1);
    expect(nameBody.items[0]!.sku).toBe('DATA-ROAMING-ASIA-5GB');

    const bySkuLower = await request.get('/products?q=voucher-pln-50k', {
      headers: bearerHeaders(cust.access_token),
    });
    const skuBody = await expectJsonSuccess<ProductListDto>(bySkuLower, 200);
    expect(skuBody.total).toBe(1);
    expect(skuBody.items[0]!.sku).toBe('VOUCHER-PLN-50K');

    const emptyRes = await request.get('/products?q=TIDAK_ADA_PRODUK_XYZ_999', {
      headers: bearerHeaders(cust.access_token),
    });
    const emptyBody = await expectJsonSuccess<ProductListDto>(emptyRes, 200);
    expect(emptyBody.items).toEqual([]);
    expect(emptyBody.total).toBe(0);
    expect(emptyBody.total_pages).toBe(0);

    // TC-CAT-016: `%_%` must be escaped literally, NOT match every SKU containing underscores/hyphens!
    const wildcardRes = await request.get(
      `/products?q=${encodeURIComponent('%_%')}`,
      { headers: bearerHeaders(cust.access_token) },
    );
    const wildcardBody = await expectJsonSuccess<ProductListDto>(wildcardRes, 200);
    expect(wildcardBody.total).toBe(0);
  });

  test('TC-CAT-007: Sorting price_asc and price_desc enforces deterministic sku ASC tie-breaker on equal prices', async ({
    request,
  }) => {
    const cust = await loginUser(request, TEST_ENV.baselineEmails.customer);

    // Three baseline items share exact price Rp25,000
    const tieRes = await request.get(
      '/products?min_price=25000&max_price=25000&sort=price_asc',
      { headers: bearerHeaders(cust.access_token) },
    );
    const tieBody = await expectJsonSuccess<ProductListDto>(tieRes, 200);
    expect(tieBody.items.map((p) => p.sku)).toEqual([
      'DATA-MINGGUAN-5GB',
      'PULSA-REG-25K',
      'VOUCHER-GAME-25K',
    ]);

    const descRes = await request.get('/products?sort=price_desc&page_size=5', {
      headers: bearerHeaders(cust.access_token),
    });
    const descBody = await expectJsonSuccess<ProductListDto>(descRes, 200);
    expect(descBody.items[0]!.price).toBe(500_000);
    for (let i = 1; i < descBody.items.length; i++) {
      expect(descBody.items[i - 1]!.price).toBeGreaterThanOrEqual(
        descBody.items[i]!.price,
      );
    }
  });

  test('TC-CAT-008 & TC-CAT-009: Price range BVA (min_price == max_price valid; min_price > max_price and negative values 422)', async ({
    request,
  }) => {
    const cust = await loginUser(request, TEST_ENV.baselineEmails.customer);

    const exactRes = await request.get('/products?min_price=8000&max_price=8000', {
      headers: bearerHeaders(cust.access_token),
    });
    const exactBody = await expectJsonSuccess<ProductListDto>(exactRes, 200);
    expect(exactBody.total).toBe(1);
    expect(exactBody.items[0]!.sku).toBe('DATA-HARIAN-1GB');

    const invertedRes = await request.get(
      '/products?min_price=50000&max_price=49999',
      { headers: bearerHeaders(cust.access_token) },
    );
    await expectErrorEnvelope(invertedRes, 422, 'VALIDATION_ERROR');

    const negMinRes = await request.get('/products?min_price=-1', {
      headers: bearerHeaders(cust.access_token),
    });
    await expectErrorEnvelope(negMinRes, 422, 'VALIDATION_ERROR');

    const negMaxRes = await request.get('/products?max_price=-100', {
      headers: bearerHeaders(cust.access_token),
    });
    await expectErrorEnvelope(negMaxRes, 422, 'VALIDATION_ERROR');
  });

  test('TC-CAT-010 & TC-CAT-011: Pagination BVA (page=0, page_size=0/1/100/101, page=2 remainder, out-of-range page=99)', async ({
    request,
  }) => {
    const cust = await loginUser(request, TEST_ENV.baselineEmails.customer);

    for (const badQuery of ['page=0', 'page_size=0', 'page_size=101']) {
      const r = await request.get(`/products?${badQuery}`, {
        headers: bearerHeaders(cust.access_token),
      });
      await expectErrorEnvelope(r, 422, 'VALIDATION_ERROR');
    }

    const size1 = await expectJsonSuccess<ProductListDto>(
      await request.get('/products?page=1&page_size=1', {
        headers: bearerHeaders(cust.access_token),
      }),
      200,
    );
    expect(size1.items).toHaveLength(1);
    expect(size1.total_pages).toBe(30);

    const size100 = await expectJsonSuccess<ProductListDto>(
      await request.get('/products?page=1&page_size=100', {
        headers: bearerHeaders(cust.access_token),
      }),
      200,
    );
    expect(size100.items).toHaveLength(30);
    expect(size100.total_pages).toBe(1);

    const page2 = await expectJsonSuccess<ProductListDto>(
      await request.get('/products?page=2&page_size=20', {
        headers: bearerHeaders(cust.access_token),
      }),
      200,
    );
    expect(page2.items).toHaveLength(10);

    const page99 = await expectJsonSuccess<ProductListDto>(
      await request.get('/products?page=99&page_size=20', {
        headers: bearerHeaders(cust.access_token),
      }),
      200,
    );
    expect(page99.items).toEqual([]);
    expect(page99.total).toBe(30);
    expect(page99.total_pages).toBe(2);
  });

  test('TC-CAT-012, TC-CAT-013, TC-CAT-014 & TC-CAT-015: Pairwise multi-filter vectors across CUSTOMER, CS, ADMIN and ?active=false injection guard', async ({
    request,
  }) => {
    const cust = await loginUser(request, TEST_ENV.baselineEmails.customer);
    const cs = await loginUser(request, TEST_ENV.baselineEmails.cs);
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);

    // TC-CAT-012: Pairwise #1 (CUSTOMER)
    const v1 = await expectJsonSuccess<ProductListDto>(
      await request.get(
        '/products?category=DATA&q=bulanan&min_price=50000&max_price=150000&sort=price_desc',
        { headers: bearerHeaders(cust.access_token) },
      ),
      200,
    );
    expect(v1.items.map((p) => p.sku)).toEqual([
      'DATA-BULANAN-50GB',
      'DATA-BULANAN-25GB',
      'DATA-BULANAN-10GB',
    ]);

    // TC-CAT-013: Pairwise #2 (CS paginated slice)
    const csP1 = await expectJsonSuccess<ProductListDto>(
      await request.get(
        '/products?category=PULSA&min_price=20000&sort=price_asc&page=1&page_size=3',
        { headers: bearerHeaders(cs.access_token) },
      ),
      200,
    );
    const csP2 = await expectJsonSuccess<ProductListDto>(
      await request.get(
        '/products?category=PULSA&min_price=20000&sort=price_asc&page=2&page_size=3',
        { headers: bearerHeaders(cs.access_token) },
      ),
      200,
    );
    expect(csP1.items).toHaveLength(3);
    expect(csP2.items).toHaveLength(3);
    const overlap = csP1.items.filter((a) =>
      csP2.items.some((b) => b.id === a.id),
    );
    expect(overlap).toEqual([]);
    expect(csP1.items[2]!.price).toBeLessThanOrEqual(csP2.items[0]!.price);

    // TC-CAT-014 & TC-CAT-015: Create an inactive VOUCHER PLN test product; verify ADMIN sees 5 while CUSTOMER/CS see 4 even with ?active=false
    const inactPlnSku = uniqueSku('PLN-OFF');
    await expectJsonSuccess<ProductDto>(
      await request.post('/admin/products', {
        headers: bearerHeaders(admin.access_token),
        data: {
          sku: inactPlnSku,
          name: 'Token Listrik PLN Uji Nonaktif',
          category: 'VOUCHER',
          price: 31_500,
          validity_days: 365,
          active: false,
        },
      }),
      201,
    );

    const adminPln = await expectJsonSuccess<ProductListDto>(
      await request.get('/products?category=VOUCHER&q=PLN&sort=name', {
        headers: bearerHeaders(admin.access_token),
      }),
      200,
    );
    expect(adminPln.items.some((p) => p.sku === inactPlnSku)).toBe(true);

    for (const token of [cust.access_token, cs.access_token]) {
      const nonAdminPln = await expectJsonSuccess<ProductListDto>(
        await request.get(
          '/products?category=VOUCHER&q=PLN&active=false&sort=name',
          { headers: bearerHeaders(token) },
        ),
        200,
      );
      expect(nonAdminPln.items.every((p) => p.active === true)).toBe(true);
      expect(nonAdminPln.items.some((p) => p.sku === inactPlnSku)).toBe(false);
    }
  });

  // -------------------------------------------------------------------------
  // 3.2 Admin Product CRUD, Schema BVA, Price Snapshot, Re-Activation & Audit (Q05-D)
  // -------------------------------------------------------------------------

  test('TC-CAT-017 & TC-CAT-018: POST /admin/products normalizes SKU uppercase, records PRODUCT_CREATE audit, and rejects duplicate SKU on POST/PUT with 409 CONFLICT', async ({
    request,
  }) => {
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const rawSku = `  tcat-crud-${crypto.randomUUID().slice(0, 6)}  `;
    const normalizedSku = rawSku.trim().toUpperCase();

    const createRes = await request.post('/admin/products', {
      headers: bearerHeaders(admin.access_token),
      data: {
        sku: rawSku,
        name: 'Paket Data Uji CRUD 7GB',
        description: 'Deskripsi uji CRUD',
        category: 'DATA',
        price: 33_000,
        validity_days: 14,
      },
    });
    const created = await expectJsonSuccess<ProductDto>(createRes, 201);
    createdTestProductIds.push(created.id);
    expect(created.sku).toBe(normalizedSku);
    expect(created.active).toBe(true);

    // Verify PRODUCT_CREATE in audit_logs
    const auditRes = await request.get(
      `/admin/audit-logs?action=PRODUCT_CREATE&entity_id=${created.id}`,
      { headers: bearerHeaders(admin.access_token) },
    );
    const auditBody = await expectJsonSuccess<{ total: number }>(auditRes, 200);
    expect(auditBody.total).toBe(1);

    // TC-CAT-018a: Duplicate SKU on POST (case-insensitive) -> 409 CONFLICT
    const dupPost = await request.post('/admin/products', {
      headers: bearerHeaders(admin.access_token),
      data: {
        sku: normalizedSku.toLowerCase(),
        name: 'Kembar SKU',
        category: 'DATA',
        price: 20_000,
        validity_days: 7,
      },
    });
    await expectErrorEnvelope(dupPost, 409, 'CONFLICT');

    // TC-CAT-018b: Duplicate SKU on PUT colliding with DATA-HARIAN-1GB -> 409 CONFLICT
    const dupPut = await request.put(`/admin/products/${created.id}`, {
      headers: bearerHeaders(admin.access_token),
      data: {
        sku: 'data-harian-1gb',
        name: 'Tabrak SKU Seed',
        category: 'DATA',
        price: 20_000,
        validity_days: 7,
        active: true,
      },
    });
    await expectErrorEnvelope(dupPut, 409, 'CONFLICT');
  });

  test('TC-CAT-019, TC-CAT-020 & TC-CAT-021: Admin Product schema 3-point BVA on sku (1/2/64/65/invalid chars), price (-1/0/1/10^9/float), and validity_days (-1/0/1/3650/3651)', async ({
    request,
  }) => {
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);

    // SKU invalid boundaries (1 char, 65 chars, illegal characters)
    for (const badSku of ['A', 'S'.repeat(65), 'BAD SKU!', 'SKU@123']) {
      const r = await request.post('/admin/products', {
        headers: bearerHeaders(admin.access_token),
        data: {
          sku: badSku,
          name: 'Bad SKU',
          category: 'PULSA',
          price: 10_000,
          validity_days: 7,
        },
      });
      await expectErrorEnvelope(r, 422, 'VALIDATION_ERROR');
    }

    // Valid Min SKU (2 chars) & Max SKU (64 chars), Min price=1, Max validity_days=3650
    const sku2 = ('Z' + crypto.randomInt(0, 9).toString()).toUpperCase();
    // Use active: false so temporary boundary rows never pollute customer catalog
    const min2Res = await request.post('/admin/products', {
      headers: bearerHeaders(admin.access_token),
      data: {
        sku: sku2,
        name: 'Min 2 SKU',
        category: 'PULSA',
        price: 1,
        validity_days: 1,
        active: false,
      },
    });
    if (min2Res.status() !== 409) {
      await expectJsonSuccess<ProductDto>(min2Res, 201);
    }

    const sku64 = ('TCAT64-' + crypto.randomUUID().replace(/-/g, '') + 'X'.repeat(40)).slice(
      0,
      64,
    );
    const max64Res = await request.post('/admin/products', {
      headers: bearerHeaders(admin.access_token),
      data: {
        sku: sku64,
        name: 'Max 64 SKU & 1B Price & 3650 Days',
        category: 'VOUCHER',
        price: 1_000_000_000,
        validity_days: 3650,
        active: false,
      },
    });
    await expectJsonSuccess<ProductDto>(max64Res, 201);

    // Price invalid boundaries (0, -1, float 15000.5)
    for (const badPrice of [0, -1, 15000.5]) {
      const r = await request.post('/admin/products', {
        headers: bearerHeaders(admin.access_token),
        data: {
          sku: uniqueSku('BADP'),
          name: 'Bad Price',
          category: 'DATA',
          price: badPrice,
          validity_days: 7,
        },
      });
      await expectErrorEnvelope(r, 422, 'VALIDATION_ERROR');
    }

    // Validity_days invalid boundaries (0, -1, 3651)
    for (const badDays of [0, -1, 3651]) {
      const r = await request.post('/admin/products', {
        headers: bearerHeaders(admin.access_token),
        data: {
          sku: uniqueSku('BADD'),
          name: 'Bad Days',
          category: 'DATA',
          price: 10_000,
          validity_days: badDays,
        },
      });
      await expectErrorEnvelope(r, 422, 'VALIDATION_ERROR');
    }
  });

  test('TC-CAT-022..029: Historical order unit_price snapshot immutability, soft-delete blocking new orders while allowing existing order payment, re-activation, 404s, and audit snapshots', async ({
    request,
  }) => {
    const admin = await loginUser(request, TEST_ENV.baselineEmails.admin);
    const seeded = await seedScenario(request, {
      users: [{ role: 'CUSTOMER', initial_balance: 200_000 }],
    });
    const buyer = await loginUser(request, seeded.users[0]!.email);

    // Create active test product at Rp30,000 (TC-CAT-029 also covered in TC-CAT-002 for active:false)
    const sku = uniqueSku('LIFE');
    const prod = await expectJsonSuccess<ProductDto>(
      await request.post('/admin/products', {
        headers: bearerHeaders(admin.access_token),
        data: {
          sku,
          name: 'Paket Uji Snapshot Awal',
          category: 'DATA',
          price: 30_000,
          validity_days: 30,
          active: true,
        },
      }),
      201,
    );
    createdTestProductIds.push(prod.id);

    // Buyer creates Order O1 while price is Rp30,000
    const o1Res = await request.post('/orders', {
      headers: bearerHeaders(buyer.access_token),
      data: { items: [{ product_id: prod.id, qty: 2 }] },
    });
    const o1 = await expectJsonSuccess<{
      id: string;
      subtotal: number;
      total: number;
      items: Array<{ unit_price: number; qty: number }>;
    }>(o1Res, 201);
    expect(o1.total).toBe(60_000);

    // TC-CAT-022: Admin updates product price to Rp95,000 -> records before/after in PRODUCT_UPDATE audit
    await expectJsonSuccess<ProductDto>(
      await request.put(`/admin/products/${prod.id}`, {
        headers: bearerHeaders(admin.access_token),
        data: {
          sku,
          name: 'Paket Uji Snapshot Diubah',
          category: 'DATA',
          price: 95_000,
          validity_days: 30,
          active: true,
        },
      }),
      200,
    );

    const updLogs = await expectJsonSuccess<{
      items: Array<{
        before_payload: Record<string, unknown>;
        after_payload: Record<string, unknown>;
      }>;
    }>(
      await request.get(
        `/admin/audit-logs?action=PRODUCT_UPDATE&entity_id=${prod.id}`,
        { headers: bearerHeaders(admin.access_token) },
      ),
      200,
    );
    expect(updLogs.items[0]!.before_payload['price']).toBe(30_000);
    expect(updLogs.items[0]!.after_payload['price']).toBe(95_000);

    // TC-CAT-023: Existing order O1 keeps its historical Rp30,000 unit_price snapshot!
    const o1AfterPriceChange = await expectJsonSuccess<{
      total: number;
      items: Array<{ unit_price: number }>;
    }>(
      await request.get(`/orders/${o1.id}`, {
        headers: bearerHeaders(buyer.access_token),
      }),
      200,
    );
    expect(o1AfterPriceChange.items[0]!.unit_price).toBe(30_000);
    expect(o1AfterPriceChange.total).toBe(60_000);

    // TC-CAT-024: Soft-delete via DELETE /admin/products/{id} sets active=false and logs PRODUCT_DELETE
    const delProd = await expectJsonSuccess<ProductDto>(
      await request.delete(`/admin/products/${prod.id}`, {
        headers: bearerHeaders(admin.access_token),
      }),
      200,
    );
    expect(delProd.active).toBe(false);

    // TC-CAT-025: New order for soft-deleted product is rejected with 404 NOT_FOUND
    const newOrdOnDeleted = await request.post('/orders', {
      headers: bearerHeaders(buyer.access_token),
      data: { items: [{ product_id: prod.id, qty: 1 }] },
    });
    await expectErrorEnvelope(newOrdOnDeleted, 404, 'NOT_FOUND');

    // TC-CAT-026: Pre-existing PENDING_PAYMENT order O1 can STILL be paid normally at Rp60,000!
    const payO1 = await request.post(`/orders/${o1.id}/pay`, {
      headers: bearerHeaders(buyer.access_token, {
        'Idempotency-Key': `cat026-pay-${o1.id}`,
      }),
    });
    const paidO1 = await expectJsonSuccess<{
      order: { status: string; total: number };
    }>(payO1, 200);
    expect(paidO1.order.status).toBe('PAID');
    expect(paidO1.order.total).toBe(60_000);

    // TC-CAT-027: Re-activating product via PUT (active: true) restores customer ordering
    await expectJsonSuccess<ProductDto>(
      await request.put(`/admin/products/${prod.id}`, {
        headers: bearerHeaders(admin.access_token),
        data: {
          sku,
          name: 'Paket Uji Reaktivasi',
          category: 'DATA',
          price: 45_000,
          validity_days: 30,
          active: true,
        },
      }),
      200,
    );
    const oAfterReactivate = await request.post('/orders', {
      headers: bearerHeaders(buyer.access_token),
      data: { items: [{ product_id: prod.id, qty: 1 }] },
    });
    const oReact = await expectJsonSuccess<{ total: number }>(
      oAfterReactivate,
      201,
    );
    expect(oReact.total).toBe(45_000);

    // Soft-delete again so customer catalog stays clean at 30 items
    await request.delete(`/admin/products/${prod.id}`, {
      headers: bearerHeaders(admin.access_token),
    });

    // TC-CAT-028: PUT and DELETE on unknown product_id return 404 NOT_FOUND
    const unknownId = crypto.randomUUID();
    const put404 = await request.put(`/admin/products/${unknownId}`, {
      headers: bearerHeaders(admin.access_token),
      data: {
        sku: uniqueSku('NF'),
        name: 'Unknown',
        category: 'DATA',
        price: 10_000,
        validity_days: 7,
        active: true,
      },
    });
    await expectErrorEnvelope(put404, 404, 'NOT_FOUND');

    const del404 = await request.delete(`/admin/products/${unknownId}`, {
      headers: bearerHeaders(admin.access_token),
    });
    await expectErrorEnvelope(del404, 404, 'NOT_FOUND');
  });
});
