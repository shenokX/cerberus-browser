'use strict';

(() => {
  const paths = {
    minimize: 'M1 6h10',
    maximize: 'M1.5 1.5h9v9h-9z',
    restore: 'M4.5 3V1.5h6v6H9M1.5 4.5h6v6h-6z',
    close: 'm1.5 1.5 9 9m0-9-9 9',
  };

  function setAppearance(button, label, icon) {
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" aria-hidden="true"><path d="${paths[icon]}" /></svg>`;
  }

  window.mountWindowControls = (api, showToast) => {
    if (!api.windowControl) {
      return;
    }
    const controls = document.createElement('div');
    controls.className = 'window-controls';
    controls.setAttribute('role', 'group');
    controls.setAttribute('aria-label', 'Управление окном');

    function addButton(action, label) {
      const button = document.createElement('button');
      button.className = 'window-control';
      button.type = 'button';
      button.dataset.windowAction = action;
      setAppearance(button, label, action);
      button.addEventListener('click', () => {
        api.windowControl(action).catch((error) => showToast(error.message, 'error'));
      });
      controls.append(button);
      return button;
    }

    addButton('minimize', 'Свернуть');
    const maximize = addButton('maximize', 'Развернуть');
    addButton('close', 'Закрыть');
    document.querySelector('.titlebar').append(controls);

    return (maximized) => {
      const label = maximized ? 'Восстановить размер' : 'Развернуть';
      if (maximize.title !== label) {
        setAppearance(maximize, label, maximized ? 'restore' : 'maximize');
      }
    };
  };
})();
