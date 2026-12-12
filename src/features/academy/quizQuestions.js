import { AcademyError } from './database.js';
import { httpsAcademyUrl } from './richText.js';
import { isVisualAsset } from './visualAssets.js';

const types = new Set(['single_choice', 'multiple_choice', 'true_false', 'image_choice', 'order', 'matching', 'short_answer']);
const icons = new Set(['palette', 'type', 'image', 'layers', 'mouse-pointer', 'layout', 'pencil', 'accessibility',
  'folder', 'play', 'square', 'circle', 'triangle', 'diamond', 'share', 'calendar', 'list-checks',
  'scan-line', 'crop', 'paperclip', 'table', 'map-pin', 'navigation', 'shield', 'sparkles']);
const trueFalseOptions = [{ id: 'true', label: 'True' }, { id: 'false', label: 'False' }];

const plainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const cleanId = (value) => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(value);
const cleanText = (value, limit) => typeof value === 'string' && value.length <= limit && value.trim();

function options(input, invalid) {
  if (!Array.isArray(input) || input.length < 2 || input.length > 8) invalid('enter 2 to 8 choices.');
  const result = input.map((item) => {
    if (!plainObject(item)) invalid('check the choice labels and icons.');
    const { id, label, icon } = item;
    if (!cleanId(id) || !cleanText(label, 180) || (icon && !icons.has(icon) && !isVisualAsset(icon))) invalid('check the choice labels and icons.');
    return { id, label: label.trim(), ...(icon ? { icon } : {}) };
  });
  if (new Set(result.map(({ id }) => id)).size !== result.length) invalid('each choice needs a unique ID.');
  return result;
}

function validAnswer(question, value, key = false) {
  if (question.type === 'short_answer') {
    if (!key || !Array.isArray(value)) return Boolean(cleanText(value, 180));
    return value.length > 0 && value.length <= 8 && value.every((text) => cleanText(text, 180));
  }
  const ids = new Set(question.options.map(({ id }) => id));
  if (question.type === 'matching') {
    const rightIds = new Set(question.matches.map(({ id }) => id));
    if (!plainObject(value) || Object.keys(value).length !== ids.size) return false;
    const selected = [...ids].map((id) => Object.hasOwn(value, id) ? value[id] : null);
    return selected.every((id) => rightIds.has(id)) && new Set(selected).size === ids.size;
  }
  if (question.type === 'order' || question.type === 'multiple_choice') {
    return Array.isArray(value) && value.length > 0 && value.length <= ids.size &&
      (question.type !== 'order' || value.length === ids.size) &&
      value.every((id) => ids.has(id)) && new Set(value).size === value.length;
  }
  return ids.has(value);
}

export function validateQuizQuestions(questions) {
  if (!Array.isArray(questions) || questions.length < 5 || questions.length > 15) {
    throw new AcademyError(400, 'Add 5 to 15 questions.');
  }
  const result = questions.map((input, index) => {
    const invalid = (message) => { throw new AcademyError(400, `Question ${index + 1} needs attention. ${message}`); };
    if (!plainObject(input) || !cleanId(input.id) || !types.has(input.type)) invalid('Choose a question type.');
    const { id, type, points, answer } = input;
    const prompt = cleanText(input.prompt, 500);
    const explanation = cleanText(input.explanation, 600);
    if (!prompt || !explanation) invalid('Enter a prompt and a short explanation.');
    if (!Number.isInteger(points) || points < 1 || points > 100) invalid('Enter a positive whole number of points.');
    const question = { id, type, prompt, points, explanation };
    if (type === 'true_false') question.options = trueFalseOptions;
    else if (type !== 'short_answer') question.options = options(input.options, invalid);
    if (type === 'matching') {
      question.matches = options(input.matches, invalid);
      if (question.options.length !== question.matches.length) invalid('Use the same number of items in both columns.');
    }
    if (input.imageUrl) {
      question.imageUrl = httpsAcademyUrl(input.imageUrl);
      question.imageAlt = cleanText(input.imageAlt, 300);
      if (!question.imageUrl || !question.imageAlt) invalid('Enter a complete HTTPS image address and a short image description.');
    }
    if (type === 'image_choice' && !question.imageUrl && !question.options.some(({ icon }) => icon)) {
      invalid('Add an image or an icon choice.');
    }
    if (!validAnswer(question, answer, true)) invalid('Select a valid answer.');
    return { ...question, answer };
  });
  if (new Set(result.map(({ id }) => id)).size !== result.length) throw new AcademyError(400, 'Give each question a unique ID.');
  if (result.reduce((sum, question) => sum + question.points, 0) !== 100) throw new AcademyError(400, 'Set the total to 100 points.');
  return result;
}

function normalizedShortAnswer(text) {
  return text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function correctResponse(question, response) {
  const { type, answer } = question;
  if (type === 'short_answer') return [answer].flat().some((item) => normalizedShortAnswer(item) === normalizedShortAnswer(response));
  if (type === 'matching') return Object.keys(answer).every((id) => answer[id] === response[id]);
  if (type === 'order') return answer.every((id, index) => response[index] === id);
  if (type === 'multiple_choice') return answer.length === response.length && answer.every((id) => response.includes(id));
  return answer === response;
}

export function answerLabel(question, response) {
  if (question.type === 'short_answer') return [response].flat().join(' / ');
  const labels = new Map(question.options.map(({ id, label }) => [id, label]));
  if (question.type === 'matching') {
    const matches = new Map(question.matches.map(({ id, label }) => [id, label]));
    return question.options.map(({ id, label }) => label + ' → ' + matches.get(response[id])).join(', ');
  }
  return [response].flat().map((id) => labels.get(id)).join(question.type === 'order' ? ' → ' : ', ');
}

export function gradeQuizQuestion(question, response, index) {
  if (!validAnswer(question, response)) throw new AcademyError(400, `Check your answer for question ${index + 1}.`);
  const correct = correctResponse(question, response);
  return {
    questionId: question.id,
    prompt: question.prompt,
    points: question.points,
    earnedPoints: correct ? question.points : 0,
    correct,
    correctAnswer: question.answer,
    correctAnswerLabel: answerLabel(question, question.answer),
    submittedAnswerLabel: answerLabel(question, response),
    explanation: question.explanation,
  };
}

export function gradeQuiz(questions, answers) {
  if (!plainObject(answers) || Object.keys(answers).length !== questions.length) {
    throw new AcademyError(400, `Answer all ${questions.length} questions before submitting.`);
  }
  const feedback = questions.map((question, index) => {
    const response = Object.hasOwn(answers, question.id) ? answers[question.id] : null;
    return gradeQuizQuestion(question, response, index);
  });
  return { score: feedback.reduce((sum, item) => sum + item.earnedPoints, 0), feedback };
}

export function studentQuizQuestions(questions) {
  return questions.map(({ id, type, prompt, points, options, matches, imageUrl, imageAlt }) =>
    ({ id, type, prompt, points, options, matches, imageUrl, imageAlt }));
}
