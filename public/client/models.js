import { $ } from './dom.js';
import { userStorageKey } from './state.js';

let availableModels = [];

const effortLabels = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
  ultra: 'Ultra',
  persistent: 'Persistent',
};
const featuredModelIds = ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'];

function selectedModel() {
  return (
    availableModels.find((model) => model.id === $('#model-select').value) ||
    availableModels.find((model) => model.isDefault) ||
    availableModels[0]
  );
}

function modelLabel(model) {
  return model.displayName?.replace(/^(GPT-[\d.]+)-/, '$1 ') || model.model || model.id;
}

function renderModelChoices() {
  const featured = featuredModelIds.map((id) => availableModels.find((model) => model.id === id)).filter(Boolean);
  const defaultModel = availableModels.find((model) => model.isDefault) || availableModels[0];
  if (!featured.includes(defaultModel)) featured.unshift(defaultModel);
  const legacy = availableModels.filter((model) => !featured.includes(model));
  const choice = (label, id) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'model-choice';
    button.dataset.model = id;
    button.textContent = label;
    return button;
  };
  $('#featured-models').replaceChildren(
    choice('默认', ''),
    ...featured.map((model) => choice(modelLabel(model), model.id))
  );
  $('#legacy-model-options').replaceChildren(...legacy.map((model) => choice(modelLabel(model), model.id)));
  $('#legacy-models').hidden = !legacy.length;
}

function renderReasoningValue() {
  const model = selectedModel();
  const options = $('#effort-select');
  const slider = $('#reasoning-slider');
  const label = options.selectedOptions[0]?.textContent || 'Default';
  const modelName = modelLabel(model);
  $('#model-trigger-name').textContent = modelName;
  const triggerEffort = $('#model-trigger-effort');
  $('#effort-trigger').hidden = options.disabled;
  $('#effort-trigger').setAttribute('aria-label', `Reasoning effort, ${label}`);
  $('#model-trigger').setAttribute('aria-label', `选择模型，当前为${modelName}`);
  triggerEffort.textContent = label;
  $('#reasoning-current').textContent = label;
  slider.value = Math.max(0, options.selectedIndex);
  slider.setAttribute('aria-valuetext', label);
  const progress = slider.max > 0 ? (100 * Number(slider.value)) / Number(slider.max) : 0;
  $('#reasoning-scale').style.setProperty('--reasoning-progress', `${progress}%`);
  for (const choice of $('#model-panel').querySelectorAll('[data-model]')) {
    choice.setAttribute('aria-pressed', String(choice.dataset.model === $('#model-select').value));
  }
}

function renderEfforts(preferred) {
  const model = selectedModel();
  const options = $('#effort-select');
  const efforts = model.supportedReasoningEfforts || [];
  options.replaceChildren(
    ...efforts.map((entry) => {
      const option = new Option(
        effortLabels[entry.reasoningEffort] || entry.reasoningEffort,
        entry.reasoningEffort
      );
      option.title = entry.description || '';
      return option;
    })
  );
  options.disabled = !efforts.length;
  if (options.disabled) options.add(new Option('Default', ''));
  else {
    const supported = efforts.some((entry) => entry.reasoningEffort === preferred);
    options.value = supported ? preferred : model.defaultReasoningEffort;
    if (options.selectedIndex < 0) options.selectedIndex = 0;
  }
  const slider = $('#reasoning-slider');
  slider.max = Math.max(0, efforts.length - 1);
  slider.disabled = efforts.length < 2;
  $('#reasoning-scale').hidden = slider.disabled;
  const endpoints = $('#reasoning-endpoints');
  endpoints.hidden = slider.disabled;
  $('#reasoning-ticks').replaceChildren(...efforts.map(() => document.createElement('span')));
  if (!slider.disabled) {
    endpoints.replaceChildren(
      ...[options.options[0], options.options[options.length - 1]].map((option) => {
        const label = document.createElement('span');
        label.textContent = option.textContent;
        return label;
      })
    );
  }
  renderReasoningValue();
}

const modelPopover = $('#model-popover');
let pickerTrigger = null;

function positionPicker() {
  if (!pickerTrigger) return;
  const anchor = pickerTrigger.getBoundingClientRect();
  const viewport = window.visualViewport;
  const topEdge = (viewport?.offsetTop || 0) + 12;
  const bottomEdge = (viewport?.height || innerHeight) + topEdge - 24;
  const above = anchor.top - topEdge - 8;
  const below = bottomEdge - anchor.bottom - 8;
  const needed = Math.min(298, modelPopover.scrollHeight);
  const openAbove = ($('#app').dataset.page !== 'home' && above >= needed) || (below < needed && above >= below);
  const space = openAbove ? above : below;
  modelPopover.style.maxHeight = `${Math.max(0, space)}px`;
  const rect = modelPopover.getBoundingClientRect();
  modelPopover.style.top = `${openAbove ? anchor.top - 8 - rect.height : anchor.bottom + 8}px`;
  modelPopover.style.left = `${Math.max(12, Math.min(anchor.left, innerWidth - rect.width - 12))}px`;
}

function closeModelPicker(restoreFocus = false) {
  modelPopover.hidden = true;
  pickerTrigger?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) pickerTrigger?.focus({ preventScroll: true });
  pickerTrigger = null;
}

function togglePicker(trigger) {
  if (pickerTrigger === trigger) return closeModelPicker();
  closeModelPicker();
  pickerTrigger = trigger;
  const models = trigger.id === 'model-trigger';
  $('#model-panel').hidden = !models;
  $('#reasoning-panel').hidden = models;
  modelPopover.hidden = false;
  trigger.setAttribute('aria-expanded', 'true');
  const selected = $('#model-panel [aria-pressed="true"]');
  $('#legacy-models').open = $('#legacy-model-options').contains(selected);
  modelPopover.scrollTop = 0;
  positionPicker();
  if (models) {
    selected?.focus({ preventScroll: true });
    if (selected && selected.getBoundingClientRect().bottom > modelPopover.getBoundingClientRect().bottom) {
      modelPopover.scrollTop = selected.offsetTop - 24;
    }
  } else $('#reasoning-slider').focus({ preventScroll: true });
}

for (const trigger of document.querySelectorAll('.picker-trigger')) {
  trigger.addEventListener('click', () => togglePicker(trigger));
}
$('#legacy-models').addEventListener('toggle', positionPicker);
window.addEventListener('resize', positionPicker);
window.visualViewport?.addEventListener('resize', positionPicker);
$('#model-panel').addEventListener('keydown', (event) => {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const choices = Array.from(event.currentTarget.querySelectorAll('button, summary')).filter(
    (item) => item.offsetWidth
  );
  const index = choices.indexOf(document.activeElement);
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? choices.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length;
  event.preventDefault();
  choices[next]?.focus();
});
$('#model-panel').addEventListener('click', (event) => {
  const choice = event.target.closest('[data-model]');
  if (!choice) return;
  const select = $('#model-select');
  if (select.value !== choice.dataset.model) {
    select.value = choice.dataset.model;
    select.dispatchEvent(new Event('change'));
  }
  closeModelPicker(true);
});
$('#reasoning-slider').addEventListener('input', (event) => {
  const select = $('#effort-select');
  select.selectedIndex = Number(event.target.value);
  select.dispatchEvent(new Event('change'));
});
document.addEventListener('click', (event) => {
  if (!$('#model-popover').hidden && !event.target.closest('.model-controls')) closeModelPicker();
});
$('#model-popover')
  .closest('.model-controls')
  .addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !$('#model-popover').hidden) {
      event.preventDefault();
      closeModelPicker(true);
    }
  });

async function loadModels() {
  const modelSelect = $('#model-select');
  const effortSelect = $('#effort-select');
  const trigger = $('#model-trigger');
  try {
    const response = await fetch('/api/models');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '无法读取模型列表');
    availableModels = result.models || [];
    if (!availableModels.length) throw new Error('当前账号没有可用模型');
    modelSelect.replaceChildren(
      new Option('默认', ''),
      ...availableModels.map((model) => new Option(modelLabel(model), model.id))
    );
    const storedModel = localStorage.getItem(userStorageKey('model'));
    modelSelect.value = availableModels.some((model) => model.id === storedModel) ? storedModel : '';
    modelSelect.disabled = false;
    renderModelChoices();
    renderEfforts(localStorage.getItem(userStorageKey('effort')));
    trigger.disabled = false;
    modelSelect.onchange = () => {
      localStorage.setItem(userStorageKey('model'), modelSelect.value);
      renderEfforts();
      localStorage.setItem(userStorageKey('effort'), effortSelect.value);
    };
    effortSelect.onchange = () => {
      localStorage.setItem(userStorageKey('effort'), effortSelect.value);
      renderReasoningValue();
    };
  } catch {
    trigger.disabled = modelSelect.disabled = effortSelect.disabled = true;
    $('#model-trigger-name').textContent = '模型暂不可用';
    $('#effort-trigger').hidden = true;
    closeModelPicker();
    modelSelect.replaceChildren(new Option('暂不可用', ''));
    effortSelect.replaceChildren(new Option('Default', ''));
    $('#hint').textContent = '暂时无法加载模型，请稍后重试。';
    $('#hint').classList.add('error');
  }
}

function syncWorkspacePreferences() {
  for (const [sourceId, targetId] of [
    ['model-select', 'workspace-model'],
    ['effort-select', 'workspace-effort'],
  ]) {
    const source = $(`#${sourceId}`);
    const target = $(`#${targetId}`);
    target.replaceChildren(...Array.from(source.options, (option) => option.cloneNode(true)));
    target.value = source.value;
    target.disabled = source.disabled;
  }
}

$('#workspace-model').addEventListener('change', (event) => {
  const select = $('#model-select');
  select.value = event.target.value;
  select.dispatchEvent(new Event('change'));
  syncWorkspacePreferences();
});
$('#workspace-effort').addEventListener('change', (event) => {
  const select = $('#effort-select');
  select.value = event.target.value;
  select.dispatchEvent(new Event('change'));
});

export { closeModelPicker, syncWorkspacePreferences, loadModels };
