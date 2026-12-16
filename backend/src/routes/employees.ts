import { Router } from "express";
import { z } from "zod";
import { EMPLOYMENT_STATUSES, employeeCreateSchema, employeeStatusSchema, employeeUpdateSchema, hrRecordCreateSchema } from "@freshflow/shared";
import { requirePermission } from "../middleware/auth.js";
import { addHrRecord, createEmployee, getEmployee, linkableUsers, listEmployees, setEmployeeStatus, updateEmployee } from "../services/employees.js";

// Mounted behind requirePermission("employee.view") (API_GUARDS /api/employees). Changes need employee.manage.
// HR records have no PUT or DELETE route on purpose (append-only).
const idParam = z.object({ id: z.coerce.number().int().positive() });
const listQuery = z.object({ q: z.string().max(100).optional(), status: z.enum(EMPLOYMENT_STATUSES).optional(), department: z.string().max(80).optional() });
const manage = requirePermission("employee.manage");

export function employeeRoutes() {
  const r = Router();
  r.get("/", async (req, res) => { res.json(await listEmployees(listQuery.parse(req.query))); });
  r.get("/linkable-users", manage, async (req, res) => {
    const except = z.coerce.number().int().positive().optional().parse(req.query.employeeId || undefined);
    res.json(await linkableUsers(except));
  });
  r.get("/:id", async (req, res) => { res.json(await getEmployee(idParam.parse(req.params).id)); });
  r.post("/", manage, async (req, res) => {
    const out = await createEmployee({ id: req.user!.id }, employeeCreateSchema.parse(req.body));
    res.status(out.replayed ? 200 : 201).json({ ...out.employee, replayed: out.replayed });
  });
  r.put("/:id", manage, async (req, res) => {
    res.json(await updateEmployee({ id: req.user!.id }, idParam.parse(req.params).id, employeeUpdateSchema.parse(req.body)));
  });
  r.post("/:id/status", manage, async (req, res) => {
    const input = employeeStatusSchema.parse(req.body);
    res.json(await setEmployeeStatus({ id: req.user!.id }, idParam.parse(req.params).id, input.to, input.reason));
  });
  r.post("/:id/records", manage, async (req, res) => {
    const out = await addHrRecord({ id: req.user!.id }, idParam.parse(req.params).id, hrRecordCreateSchema.parse(req.body));
    res.status(out.replayed ? 200 : 201).json(out);
  });
  return r;
}
