import { importCargoFile } from './io.js';
import { normalizeCargo, resolveProjectContainer } from './model.js';
import { planCargo } from './planner.js';
import { validateRestoredPlan } from './validation.js';

self.onmessage = async (event) => {
  const { file, currentContainer } = event.data || {};
  try {
    if (!file) throw new Error('没有收到待导入文件。');
    const imported = await importCargoFile(file);
    const cargo = normalizeCargo(imported.cargo);
    const migration = imported.containerMigration ||
      (imported.container ? resolveProjectContainer(imported.container) : null);
    const container = migration?.container || currentContainer;
    let plan;
    let layoutWarning = migration?.warning || '';
    if (imported.plan && !migration?.requiresReplan) {
      try {
        plan = validateRestoredPlan(imported.plan, cargo, container);
      } catch (error) {
        layoutWarning = `原布局未通过检查（${error.message}），已根据清单重新排柜。`;
      }
    }
    plan ??= planCargo(cargo, container);
    const warnings = [...new Set([
      ...(imported.warnings || []),
      ...(imported.importWarnings || []),
      ...(layoutWarning ? [layoutWarning] : [])
    ].filter(warning => typeof warning === 'string'))];
    self.postMessage({
      ok: true,
      cargo,
      container,
      plan,
      warnings,
      projectName: String(imported.projectName || file.name.replace(/\.[^.]+$/, '')),
      scenario: imported.scenario,
      strength: imported.strength
    });
  } catch (error) {
    self.postMessage({ ok: false, error: error?.message || '装箱单读取失败。' });
  }
};
