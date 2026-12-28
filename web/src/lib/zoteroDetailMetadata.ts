// Explicit Zotero bibliographic metadata. Never interpret rich text or arbitrary
// keys as HTML, URLs or executable actions. Render all strings as React text.
export const ZOTERO_DETAIL_FIELDS = [
 "title", "shortTitle", "abstractNote", "date", "dateAdded", "dateModified",
 "accessDate", "publicationTitle", "journalAbbreviation", "volume", "issue", "pages",
 "numPages", "numberOfVolumes", "edition", "series", "seriesTitle", "seriesText",
 "seriesNumber", "publisher", "place", "language", "DOI", "ISBN",
 "ISSN", "url", "conferenceName", "bookTitle", "proceedingsTitle", "university",
 "institution", "archive", "archiveLocation", "libraryCatalog", "callNumber", "rights",
 "extra", "thesisType", "reportType", "reportNumber", "websiteTitle", "websiteType",
 "type", "genre", "medium", "artworkMedium", "artworkSize", "format",
 "runningTime", "programTitle", "network", "episodeNumber", "audioRecordingFormat", "videoRecordingFormat",
 "label", "studio", "distributor", "company", "system", "programmingLanguage",
 "versionNumber", "repository", "repositoryLocation", "identifier", "number", "code",
 "codeNumber", "section", "session", "docketNumber", "court", "caseName",
 "dateDecided", "history", "legislativeBody", "country", "assignee", "applicationNumber",
 "patentNumber", "priorityNumbers", "filingDate", "issueDate", "references", "legalStatus",
 "documentNumber", "nameOfAct", "publicLawNumber", "subject", "forumTitle", "postType",
 "blogTitle", "presentationType", "meetingName", "encyclopediaTitle", "dictionaryTitle", "mapType",
 "scale", "interviewMedium", "letterType", "manuscriptType", "publicationDate", "originalDate",
 "originalPublisher", "originalPlace",
] as const
export type CloudZoteroCreator={role:string;name:string;first_name?:string;last_name?:string}
export type CloudZoteroMetadata={fields:Record<string,string>;item_type:string;creators:CloudZoteroCreator[];tags:string[]}
function object(value:unknown):Record<string,unknown>{
 return value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{}
}
function text(value:unknown):string{
 return typeof value==='string'?(value.trim()?value:''):typeof value==='number'&&Number.isFinite(value)?String(value):''
}
export function normalizeZoteroDetailMetadata(value:unknown):CloudZoteroMetadata{
 const data=object(value),fields:Record<string,string>={}
 for(const key of ZOTERO_DETAIL_FIELDS){const v=text(data[key]);if(v)fields[key]=v}
 const creators:CloudZoteroCreator[]=[]
 for(const raw of Array.isArray(data.creators)?data.creators:[]){
  const c=object(raw),first=text(c.firstName),last=text(c.lastName),name=text(c.name)||[first,last].filter(Boolean).join(' ')
  if(name)creators.push({role:text(c.creatorType),name,...(first?{first_name:first}:{}),...(last?{last_name:last}:{})})
 }
 const tags=(Array.isArray(data.tags)?data.tags:[]).map(row=>object(row).tag).filter((tag):tag is string=>typeof tag==='string'&&!!tag.trim())
 return {fields,item_type:text(data.itemType),creators,tags}
}
