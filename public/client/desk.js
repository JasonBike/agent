import { $, workspaceView } from './dom.js';
import { createProjectsUI } from './projects.js';
import { createRoutinesUI } from './routines.js';
import { createTasks } from './tasks.js';
import { createSkillsUI } from './skills.js';

const tabs = ['usage', 'tasks', 'projects', 'skills', 'memory', 'routines'];

export function createDesk(commands, notifications) {
  const projects = createProjectsUI(commands);
  const routines = createRoutinesUI(commands);
  const tasks = createTasks({ ...commands, notifications });
  const skills = createSkillsUI(commands);
  const nav = $('#desk-nav');
  const pane = $('#desk-pane');
  function select(tab) {
    if (!tabs.includes(tab)) tab = 'usage';
    workspaceView.dataset.tab = tab;
    workspaceView.classList.toggle('desk-active', tab !== 'usage');
    for (const button of nav.children) {
      if (button.dataset.desk === tab) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    pane.hidden = tab === 'usage';
    for (const section of pane.children) section.hidden = section.id !== 'desk-' + tab;
    tasks.hide();
    projects.hide();
    skills.hide();
  }
  function show(tab) {
    if (tab === 'projects') projects.show();
    if (tab === 'routines' || tab === 'memory') routines.show(tab);
    if (tab === 'tasks') tasks.show();
    if (tab === 'skills') skills.show();
  }
  nav.onclick = event => {
    const tab = event.target.closest('[data-desk]')?.dataset.desk;
    if (tab) commands.openDesk(tab);
  };
  $('#sea-tasks').onclick = () => commands.openDesk('tasks');
  return {
    select, show, sync: projects.sync, update: tasks.update,
    skillFromConversation: skills.fromConversation,
    clear() {
      select('usage');
      projects.clear();
      routines.clear();
      skills.clear();
    },
  };
}
