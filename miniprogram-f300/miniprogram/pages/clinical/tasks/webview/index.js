const { createFormWebview } = require('../../../../services/formWebview');

Page(createFormWebview(['admin', 'doctor', 'health_manager'], 'fill-tasks'));
