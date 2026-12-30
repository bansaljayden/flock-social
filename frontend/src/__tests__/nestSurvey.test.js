/** The two-question survey on the Nest: who sees it, what is sent, and the preview link. */
jest.mock('../services/api', () => ({
  __esModule: true,
  getOutingSurvey: jest.fn(),
  answerOutingSurvey: jest.fn(),
  putOffOutingSurvey: jest.fn(),
  userMessage: (err, fallback) => fallback,
}));

const React = require('react');
const { render, cleanup, fireEvent, screen, act } = require('@testing-library/react');
const api = require('../services/api');
const { default: NestSurvey, SURVEY_BEFORE, SURVEY_LAST_MONTH, surveyLinkMode, forgetSurveyReads } = require('../components/nest/NestSurvey');

const draw = async (props = {}) => {
  let out;
  await act(async () => { out = render(React.createElement(NestSurvey, { userId: 7, ...props })); });
  return out;
};
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });

beforeEach(() => {
  forgetSurveyReads();
  api.getOutingSurvey.mockReset().mockResolvedValue({ state: 'open', ask: true });
  api.answerOutingSurvey.mockReset().mockResolvedValue({ success: true });
  api.putOffOutingSurvey.mockReset().mockResolvedValue({ success: true });
});
afterEach(cleanup);

test('the banner opens both questions and sends two numbers, zero included', async () => {
  await draw();
  await press('Answer');
  type(SURVEY_BEFORE, '0');
  type(SURVEY_LAST_MONTH, 'a12x');
  await press('Send');
  expect(api.answerOutingSurvey).toHaveBeenCalledWith({ before: 0, lastMonth: 12 });
  expect(screen.getByRole('status').textContent).toBe('Thank you. That helps.');
});

test('both numbers are needed, and a failed send keeps what was typed', async () => {
  await draw();
  await press('Answer');
  type(SURVEY_BEFORE, '2');
  await press('Send');
  expect(screen.getByRole('alert').textContent).toBe('Type a number for both. Zero counts.');
  expect(api.answerOutingSurvey).not.toHaveBeenCalled();
  api.answerOutingSurvey.mockRejectedValueOnce(new Error('No connection'));
  type(SURVEY_LAST_MONTH, '4');
  await press('Send');
  expect(screen.getByRole('alert').textContent).toBe('That did not send. Try again.');
  expect(screen.getByLabelText(SURVEY_LAST_MONTH).value).toBe('4');
});

test('nothing shows for an account it is not open to', async () => {
  api.getOutingSurvey.mockResolvedValue({ state: 'closed', ask: false });
  const { container } = await draw();
  expect(container.firstChild).toBeNull();
});

test('Not now is told to the server, and the banner stays away when the Nest is drawn again', async () => {
  const first = await draw();
  await press('Not now');
  expect(api.putOffOutingSurvey).toHaveBeenCalledTimes(1);
  first.unmount();
  const again = await draw();
  expect(again.container.firstChild).toBeNull();
  expect(api.getOutingSurvey).toHaveBeenCalledTimes(1);
});

test('the preview link shows the survey to anyone and saves nothing', async () => {
  const onLinkUsed = jest.fn();
  await draw({ link: 'preview', onLinkUsed });
  expect(onLinkUsed).toHaveBeenCalledTimes(1);
  type(SURVEY_BEFORE, '1');
  type(SURVEY_LAST_MONTH, '3');
  await press('Send');
  expect(screen.getByRole('status').textContent).toContain('nothing was saved');
  expect(api.getOutingSurvey).not.toHaveBeenCalled();
  expect(api.answerOutingSurvey).not.toHaveBeenCalled();
});

test('the answer link opens the questions', async () => {
  await draw({ link: 'true' });
  expect(screen.getByLabelText(SURVEY_BEFORE)).toBeTruthy();
});

test('where the account has an answer the link offers to change it, and nothing else does', async () => {
  api.getOutingSurvey.mockResolvedValue({ state: 'answered', ask: false });
  await draw({ link: 'true' });
  expect(screen.getByText('Your account already has an answer to this survey.')).toBeTruthy();
  await press('Change it');
  type(SURVEY_BEFORE, '2');
  type(SURVEY_LAST_MONTH, '3');
  await press('Send');
  expect(api.answerOutingSurvey).toHaveBeenCalledWith({ before: 2, lastMonth: 3, again: true });
  expect(screen.getByRole('status').textContent).toBe('Thank you. That helps.');
  cleanup();
  forgetSurveyReads();
  const kept = await draw({ link: 'true' });
  await press('Close');
  expect(kept.container.firstChild).toBeNull();
  expect(api.putOffOutingSurvey).not.toHaveBeenCalled();
  cleanup();
  forgetSurveyReads();
  expect((await draw()).container.firstChild).toBeNull();
});

test('only the two known links count', () => {
  expect(surveyLinkMode('?survey=preview')).toBe('preview');
  expect(surveyLinkMode('?survey=true&x=1')).toBe('true');
  expect(surveyLinkMode('?survey=yes')).toBeNull();
  expect(surveyLinkMode('')).toBeNull();
});
